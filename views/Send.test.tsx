// SectionCard imports reanimated, whose ESM entry does not load in jest
jest.mock('react-native-reanimated', () => {
    const { View } = require('react-native');
    return {
        __esModule: true,
        default: { View },
        Easing: { bezier: () => () => 0 },
        Extrapolation: { CLAMP: 'clamp' },
        interpolate: () => 0,
        runOnJS: (fn: any) => fn,
        useSharedValue: (initial: any) => ({ value: initial }),
        useAnimatedReaction: () => {},
        useAnimatedStyle: () => ({}),
        withTiming: (toValue: number) => toValue
    };
});
jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
// the pay screens render PaymentInFlightNotice, which reads screen focus
jest.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
jest.mock('@rneui/themed', () => ({ Chip: 'Chip', Icon: 'Icon' }));
jest.mock('@react-native-clipboard/clipboard', () => ({
    getString: jest.fn()
}));
jest.mock('react-native-nfc-manager', () => ({ isSupported: jest.fn() }));
// Send validates its destination on mount; resolving to nothing keeps it
// on this screen
jest.mock('../utils/handleAnything', () => ({
    __esModule: true,
    default: jest.fn(() => Promise.resolve(undefined)),
    isClipboardValue: jest.fn()
}));
jest.mock('../utils/BackendUtils', () => ({
    supportsOnchainSends: jest.fn(() => true),
    supportsOnchainSendMax: () => true,
    supportsOnchainSendFeeRate: jest.fn(() => false),
    supportsOnchainBatching: jest.fn(() => false),
    supportsCoinControl: () => false,
    supportsKeysend: jest.fn(() => false),
    supportsAMP: jest.fn(() => false),
    supportsCashuWallet: jest.fn(() => false),
    supportsOffersDirectPay: jest.fn(() => false),
    decodeOffer: jest.fn(),
    fetchInvoiceFromOffer: jest.fn()
}));
jest.mock('../utils/AddressUtils', () => ({
    extractBolt12Offer: (value: string) =>
        value.startsWith('lno1') ? value : undefined
}));
jest.mock('../utils/NFCUtils', () => ({
    scanNfcTag: jest.fn(),
    payViaNfcTap: jest.fn()
}));
jest.mock('../stores/Stores', () => ({
    cashuStore: { cdkInitialized: false }
}));
jest.mock('../utils/AmountUtils', () => ({
    getRawAmountFromSats: jest.fn(),
    isWholeSatAmount: (sats: string | number) => Number.isInteger(Number(sats))
}));
jest.mock('../utils/GraphSyncUtils', () => ({
    clearPendingPaymentData: jest.fn()
}));
jest.mock('../utils/SleepUtils', () => ({
    // yield to the macrotask queue so the polling loop can't starve the test
    sleep: jest.fn(() => new Promise((resolve) => setImmediate(resolve)))
}));
jest.mock('../utils/LocaleUtils');
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));
jest.mock('../components/AmountInput', () => 'AmountInput');
jest.mock('../components/Button', () => 'Button');
jest.mock('../components/FeeLimit', () => 'FeeLimit');
jest.mock('../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../components/SuccessErrorMessage', () => ({
    WarningMessage: 'WarningMessage',
    ErrorMessage: 'ErrorMessage'
}));
jest.mock('../components/Header', () => 'Header');
jest.mock('../components/OnchainFeePicker', () => 'OnchainFeePicker');
jest.mock('../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../components/Switch', () => 'Switch');
jest.mock('../components/SwipeButton', () => 'SwipeButton');
jest.mock('../components/TextInput', () => 'TextInput');
jest.mock('../components/UTXOPicker', () => 'UTXOPicker');
jest.mock('../assets/images/SVG/NFC-alt.svg', () => 'NFC');
jest.mock('../assets/images/SVG/PeersContact.svg', () => 'ContactIcon');
jest.mock('../assets/images/SVG/Scan.svg', () => 'Scan');
jest.mock('../assets/images/SVG/Swap.svg', () => 'SwapIcon');
jest.mock('../models/Contact', () => class Contact {});
jest.mock('../stores/SettingsStore', () => ({
    __esModule: true,
    default: class SettingsStore {},
    DEFAULT_SLIDE_TO_PAY_THRESHOLD: 10000,
    DEFAULT_TAP_TO_PAY_LIMIT: 10000
}));

import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { TestInstance } from 'test-renderer';
import NfcManager from 'react-native-nfc-manager';
import Send from './Send';
import { Alert } from 'react-native';
import BackendUtils from '../utils/BackendUtils';
import { payViaNfcTap, scanNfcTag } from '../utils/NFCUtils';
import { getRawAmountFromSats } from '../utils/AmountUtils';
import { cashuStore as mockCashuStore } from '../stores/Stores';

const BALANCE = 500000;

const renderView = async ({
    params = {
        destination: 'bcrt1qexample',
        transactionType: 'On-chain',
        isValid: true
    },
    TransactionsStore = {},
    InvoicesStore = {},
    settings = {},
    storeSettings = {},
    lightningBalance = 0,
    SwapStore = {
        fetchSwapFeesForShortcut: jest.fn(),
        canReverseSwap: jest.fn(() => false)
    },
    implementation = 'lnd',
    isLightningReadyToSend = jest.fn()
}: {
    params?: any;
    TransactionsStore?: any;
    InvoicesStore?: any;
    settings?: any;
    // SettingsStore.settings, which render reads synchronously
    storeSettings?: any;
    lightningBalance?: number;
    SwapStore?: any;
    implementation?: string;
    isLightningReadyToSend?: jest.Mock;
} = {}) => {
    const navigation = {
        navigate: jest.fn(),
        addListener: jest.fn(() => jest.fn())
    };
    const BalanceStore = {
        confirmedBlockchainBalance: BALANCE,
        totalBlockchainBalanceAccounts: BALANCE,
        lightningBalance,
        getLightningBalance: jest.fn()
    };
    const result = await render(
        <Send
            {...({
                navigation,
                route: { params },
                BalanceStore,
                ContactStore: { contacts: [] },
                InvoicesStore,
                ModalStore: {},
                NodeInfoStore: {
                    supportsOffers: true,
                    isLightningReadyToSend
                },
                SettingsStore: {
                    implementation,
                    settings: storeSettings,
                    getSettings: jest.fn(async () => settings)
                },
                SwapStore,
                TransactionsStore,
                UTXOsStore: {}
            } as any)}
        />
    );
    return { navigation, BalanceStore, SwapStore, unmount: result.unmount };
};

const flush = () =>
    act(async () => {
        await new Promise((resolve) => setImmediate(resolve));
    });

const hosts = (type: string) =>
    screen.container.queryAll((n) => n.type === type);

const button = (title: string) =>
    hosts('Button').find((n) => n.props.title === title)!;

const amountInput = () => hosts('AmountInput')[0];

const enterAmount = (amount: string, sats: number) =>
    fireEvent(amountInput(), 'amountChange', amount, sats);

// the Switch in the row labelled `text`
const switchNextTo = (text: string) => {
    let node: TestInstance | null = screen.getByText(text);
    while (node && !node.queryAll((n) => n.type === 'Switch').length) {
        node = node.parent;
    }
    return node!.queryAll((n) => n.type === 'Switch')[0];
};

const toggleSendMax = () =>
    fireEvent(switchNextTo('views.OpenChannel.fundMax'), 'valueChange');

// AmountInput reports the balance once when send max turns on (forceUnit
// changes to sats) and stays silent when it turns off
const turnSendMaxOn = async () => {
    await toggleSendMax();
    await enterAmount(String(BALANCE), BALANCE);
};

const isProceedDisabled = () => button('general.proceed').props.disabled;

describe('Send send max toggle', () => {
    it('restores the entered amount when send max is turned off', async () => {
        await renderView();
        await enterAmount('50000', 50000);

        await turnSendMaxOn();
        expect(amountInput().props.locked).toBe(true);
        await toggleSendMax();

        expect(amountInput().props.amount).toBe('50000');
        expect(amountInput().props.locked).toBe(false);
        expect(isProceedDisabled()).toBe(false);
    });

    it('keeps a cleared amount empty when send max is turned off again', async () => {
        await renderView();
        await enterAmount('50000', 50000);
        await turnSendMaxOn();
        await toggleSendMax();

        await enterAmount('', 0);
        await turnSendMaxOn();
        await toggleSendMax();

        expect(amountInput().props.amount).toBe('');
        expect(isProceedDisabled()).toBe(true);
    });

    it('passes the restored amount on when Proceed is pressed', async () => {
        const { navigation } = await renderView();
        await enterAmount('50000', 50000);
        await turnSendMaxOn();
        await toggleSendMax();

        await fireEvent.press(button('general.proceed'));

        expect(navigation.navigate).toHaveBeenCalledWith(
            'VerifyOnChain',
            expect.objectContaining({
                destination: 'bcrt1qexample',
                amount: '50000',
                satAmount: 50000,
                fundMax: false
            })
        );
    });
});

describe('Send on-chain fractional sats', () => {
    afterEach(() => {
        (BackendUtils.supportsOnchainBatching as jest.Mock).mockReturnValue(
            false
        );
    });

    // the sats keypad allows 3 decimals, which on-chain outputs cannot carry
    it('disables Proceed for a fractional sat amount', async () => {
        await renderView();

        await enterAmount('1000000.5', 1000000.5);
        expect(isProceedDisabled()).toBe(true);

        await enterAmount('1000000', 1000000);
        expect(isProceedDisabled()).toBe(false);
    });

    it('allows Proceed with send max even if the amount was fractional', async () => {
        await renderView();
        await enterAmount('1000000.5', 1000000.5);

        await turnSendMaxOn();

        expect(isProceedDisabled()).toBe(false);
    });

    it('disables Proceed for a fractional sat amount on an added output', async () => {
        (BackendUtils.supportsOnchainBatching as jest.Mock).mockReturnValue(
            true
        );
        await renderView();
        await enterAmount('50000', 50000);
        await fireEvent.press(
            screen.getByRole('button', { name: 'views.Send.addOutput' })
        );

        const outputAddress = hosts('TextInput').at(-1)!;
        await fireEvent.changeText(outputAddress, 'bcrt1qother');
        await fireEvent(hosts('AmountInput')[1], 'amountChange', '0.5', 0.5);
        expect(isProceedDisabled()).toBe(true);

        await fireEvent(hosts('AmountInput')[1], 'amountChange', '1000', 1000);
        expect(isProceedDisabled()).toBe(false);
    });
});

describe('Send request arriving on the open screen', () => {
    // what navigate('Send', params) does to a Send that is already mounted:
    // the same instance gets new route params
    const renderOpenView = async () => {
        const ref = React.createRef<any>();
        const { navigation, BalanceStore } = await renderView();
        const props = {
            navigation,
            BalanceStore,
            ContactStore: { contacts: [] },
            InvoicesStore: {},
            ModalStore: {},
            NodeInfoStore: { supportsOffers: true },
            SettingsStore: {
                implementation: 'lnd',
                settings: {},
                getSettings: jest.fn(async () => ({}))
            },
            SwapStore: {
                fetchSwapFeesForShortcut: jest.fn(),
                canReverseSwap: jest.fn(() => false)
            },
            TransactionsStore: {},
            UTXOsStore: {}
        };
        const show = (params: any) =>
            screen.rerender(
                <Send {...({ ...props, route: { params } } as any)} ref={ref} />
            );
        await show({
            destination: 'bcrt1qexample',
            transactionType: 'On-chain',
            isValid: true
        });
        return { navigation, ref, receiveParams: show };
    };

    beforeEach(() => {
        (getRawAmountFromSats as jest.Mock).mockImplementation((sats) => ({
            amount: String(sats)
        }));
    });

    const proceedParams = async (navigation: any) => {
        await fireEvent.press(button('general.proceed'));
        return navigation.navigate.mock.calls.find(
            ([route]: [string]) => route === 'VerifyOnChain'
        )[1];
    };

    it('turns send max off when another request replaces the one under review', async () => {
        const { navigation, receiveParams } = await renderOpenView();
        await turnSendMaxOn();

        await receiveParams({
            destination: 'bcrt1qother',
            satAmount: '50000',
            transactionType: 'On-chain',
            isValid: true
        });

        expect(amountInput().props.amount).toBe('50000');
        expect(await proceedParams(navigation)).toMatchObject({
            destination: 'bcrt1qother',
            satAmount: '50000',
            fundMax: false
        });
    });

    it('turns send max off when the same destination comes back with an amount', async () => {
        const { navigation, receiveParams } = await renderOpenView();
        await turnSendMaxOn();

        await receiveParams({
            destination: 'bcrt1qexample',
            satAmount: '50000',
            transactionType: 'On-chain',
            isValid: true
        });

        expect(await proceedParams(navigation)).toMatchObject({
            satAmount: '50000',
            fundMax: false
        });
    });

    it('starts over when a request for another destination names no amount', async () => {
        const { ref, receiveParams } = await renderOpenView();
        await enterAmount('250000', 250000);
        await act(async () =>
            ref.current.setState({
                message: 'for the first destination',
                additionalOutputs: [
                    { address: 'bcrt1qsecond', amount: '1000', satAmount: 1000 }
                ]
            })
        );
        const { swipeButtonKey } = ref.current.state;

        await receiveParams({
            destination: '03'.padEnd(66, 'b'),
            transactionType: 'Keysend',
            isValid: true
        });

        expect(ref.current.state.amount).toBe('');
        expect(ref.current.state.satAmount).toBe('0');
        expect(ref.current.state.message).toBe('');
        expect(ref.current.state.additionalOutputs).toEqual([]);
        expect(ref.current.state.swipeButtonKey).not.toBe(swipeButtonKey);
    });

    it('keeps what was entered when the request under review is validated again', async () => {
        const { ref, receiveParams } = await renderOpenView();
        await enterAmount('250000', 250000);

        await receiveParams({
            destination: 'bcrt1qexample',
            transactionType: 'On-chain'
        });

        expect(ref.current.state.amount).toBe('250000');
        expect(ref.current.state.satAmount).toBe(250000);
    });

    it('keeps an amount handed in before any destination', async () => {
        const { ref, receiveParams } = await renderOpenView();
        await act(async () =>
            ref.current.setState({
                destination: '',
                transactionType: undefined,
                amount: '250000',
                satAmount: '250000'
            })
        );

        await receiveParams({
            destination: '03'.padEnd(66, 'b'),
            transactionType: 'Keysend',
            isValid: true
        });

        expect(ref.current.state.amount).toBe('250000');
        expect(ref.current.state.satAmount).toBe('250000');
    });
});

describe('Send on-chain amount card', () => {
    const supportsOnchainBatching =
        BackendUtils.supportsOnchainBatching as jest.Mock;

    beforeEach(() => supportsOnchainBatching.mockReturnValue(true));
    afterEach(() => supportsOnchainBatching.mockReturnValue(false));

    const addOutput = () =>
        fireEvent.press(
            screen.getByRole('button', { name: 'views.Send.addOutput' })
        );
    const removeButtons = () =>
        screen.queryAllByRole('button', { name: 'views.Send.removeOutput' });
    // the destination and amount inputs of each additional output, in order
    const outputInputs = () => ({
        addresses: hosts('TextInput').slice(1),
        amounts: hosts('AmountInput').slice(1)
    });
    const fillOutput = async (index: number, address: string, sats: number) => {
        await fireEvent.changeText(outputInputs().addresses[index], address);
        await fireEvent(
            outputInputs().amounts[index],
            'amountChange',
            String(sats),
            sats
        );
    };

    it('sets the amount input off from the card', async () => {
        await renderView();

        expect(amountInput().props.inputBackgroundColor).toBe('#000000');
    });

    it('adds numbered outputs after the main one', async () => {
        await renderView();
        expect(removeButtons()).toHaveLength(0);

        await addOutput();
        await addOutput();

        expect(screen.getByText('views.PSBT.output 2')).toBeOnTheScreen();
        expect(screen.getByText('views.PSBT.output 3')).toBeOnTheScreen();
        expect(removeButtons()).toHaveLength(2);
    });

    it('removes only the output whose button is pressed', async () => {
        await renderView();
        await addOutput();
        await addOutput();
        await fillOutput(0, 'bcrt1qfirst', 1000);
        await fillOutput(1, 'bcrt1qsecond', 2000);

        await fireEvent.press(removeButtons()[0]);

        expect(removeButtons()).toHaveLength(1);
        expect(outputInputs().addresses[0].props.value).toBe('bcrt1qsecond');
        expect(outputInputs().amounts[0].props.amount).toBe('2000');
    });

    it('passes the filled outputs on when Proceed is pressed', async () => {
        const { navigation } = await renderView();
        await enterAmount('50000', 50000);
        await addOutput();
        await fillOutput(0, 'bcrt1qsecond', 2000);

        await fireEvent.press(button('general.proceed'));

        expect(navigation.navigate).toHaveBeenCalledWith(
            'VerifyOnChain',
            expect.objectContaining({
                satAmount: 50000,
                additionalOutputs: [
                    {
                        address: 'bcrt1qsecond',
                        amount: '2000',
                        satAmount: 2000
                    }
                ]
            })
        );
    });

    it('blocks Proceed while an output has an address but no amount', async () => {
        await renderView();
        await enterAmount('50000', 50000);
        await addOutput();

        await fireEvent.changeText(outputInputs().addresses[0], 'bcrt1qsecond');

        expect(isProceedDisabled()).toBe(true);
    });

    it('hides Add output while send max is on', async () => {
        await renderView();

        await turnSendMaxOn();

        expect(
            screen.queryByRole('button', { name: 'views.Send.addOutput' })
        ).toBeNull();
    });

    it('offers no outputs when the backend cannot batch', async () => {
        supportsOnchainBatching.mockReturnValue(false);
        await renderView();

        expect(
            screen.queryByRole('button', { name: 'views.Send.addOutput' })
        ).toBeNull();
    });
});

describe('Send on-chain fee validation', () => {
    const supportsOnchainSendFeeRate =
        BackendUtils.supportsOnchainSendFeeRate as jest.Mock;

    beforeEach(() => supportsOnchainSendFeeRate.mockReturnValue(true));
    afterEach(() => supportsOnchainSendFeeRate.mockReturnValue(false));

    const setFee = (rate: string) =>
        fireEvent(hosts('OnchainFeePicker')[0], 'changeFee', rate);

    it.each([[''], ['0'], ['0.5'], ['5000'], ['-1'], ['abc']])(
        'disables Proceed when the fee rate is %p',
        async (rate) => {
            await renderView();
            await enterAmount('50000', 50000);

            await setFee(rate);

            expect(isProceedDisabled()).toBe(true);
        }
    );

    it.each([['1'], ['5'], ['2000']])(
        'enables Proceed and passes %p sat/vB to VerifyOnChain',
        async (rate) => {
            const { navigation } = await renderView();
            await enterAmount('50000', 50000);

            await setFee(rate);

            expect(isProceedDisabled()).toBe(false);
            await fireEvent.press(button('general.proceed'));
            expect(navigation.navigate).toHaveBeenCalledWith(
                'VerifyOnChain',
                expect.objectContaining({ fee: rate })
            );
        }
    );
});

describe('Send BOLT 12 Proceed', () => {
    const offer = 'lno1qgsyxjtl6luzd9t3pr62xr7eemp6awnejusgf6gw45q75vcfqqqqqqq';
    const decodedOffer = { description: 'coffee', isExpired: false };

    const supportsOffersDirectPay =
        BackendUtils.supportsOffersDirectPay as jest.Mock;
    const decodeOffer = BackendUtils.decodeOffer as jest.Mock;
    const fetchInvoiceFromOffer =
        BackendUtils.fetchInvoiceFromOffer as jest.Mock;

    // Opens Send on an offer the way handleAnything routes one, with a
    // 45 s payment timeout in settings, then enters the amount and a 25 sat
    // fee limit where the backend shows the fee limit
    const renderOffer = async ({
        bolt12 = offer,
        satAmount = 2500,
        paymentInFlight = false,
        decodedSats
    }: {
        bolt12?: string;
        satAmount?: number | string;
        paymentInFlight?: boolean;
        // amount the fetched invoice decodes to. Without it the decode
        // fails
        decodedSats?: number;
    } = {}) => {
        const TransactionsStore = { paymentInFlight, sendPayment: jest.fn() };
        const InvoicesStore: any = {
            getPayReq: jest.fn(async () => {
                if (decodedSats === undefined) {
                    throw new Error('decode failed');
                }
                return { getRequestAmount: decodedSats };
            })
        };
        const { navigation } = await renderView({
            params: {
                destination: offer,
                bolt12,
                transactionType: 'BOLT 12',
                isValid: true
            },
            TransactionsStore,
            InvoicesStore,
            settings: { payments: { timeoutSeconds: '45' } }
        });
        await enterAmount(String(satAmount), satAmount as number);
        const [feeLimit] = hosts('FeeLimit');
        if (feeLimit) await fireEvent(feeLimit, 'feeLimitSatChange', '25');
        return { navigation, TransactionsStore, InvoicesStore };
    };

    // Proceed is mocked as a plain host, so a press reaches payBolt12 even
    // when the button renders disabled, which exercises its own guards
    const proceed = () => fireEvent.press(button('general.proceed'));

    const errorShown = () =>
        hosts('ErrorMessage').map((n) => n.props.message)[0];

    beforeEach(() => {
        supportsOffersDirectPay.mockReset();
        decodeOffer.mockReset();
        fetchInvoiceFromOffer.mockReset();
    });

    it('only decodes the offer and opens the review screen on a direct-pay backend', async () => {
        supportsOffersDirectPay.mockReturnValue(true);
        decodeOffer.mockResolvedValue(decodedOffer);
        const { navigation, TransactionsStore } = await renderOffer();

        await proceed();

        expect(decodeOffer).toHaveBeenCalledWith({ offer });
        expect(fetchInvoiceFromOffer).not.toHaveBeenCalled();
        expect(TransactionsStore.sendPayment).not.toHaveBeenCalled();
        expect(navigation.navigate).toHaveBeenCalledTimes(1);
        expect(navigation.navigate).toHaveBeenCalledWith('Bolt12OfferReview', {
            offer,
            decodedOffer,
            satAmount: '2500',
            timeoutSeconds: '45',
            feeLimitSat: '25'
        });
        expect(button('general.proceed').props.disabled).toBe(false);
    });

    it('shows the decode error and stays on Send when the offer cannot be decoded', async () => {
        supportsOffersDirectPay.mockReturnValue(true);
        // a PascalCase code, so the assertion below shows the message went
        // through errorToUserFriendly rather than being shown raw
        decodeOffer.mockRejectedValue(new Error('InvalidBech32'));
        const { navigation, TransactionsStore } = await renderOffer();

        await proceed();

        expect(TransactionsStore.sendPayment).not.toHaveBeenCalled();
        expect(navigation.navigate).not.toHaveBeenCalled();
        expect(button('general.proceed').props.disabled).toBe(false);
        expect(errorShown()).toBe('Invalid bech32');
    });

    it('does nothing while another payment is in flight', async () => {
        supportsOffersDirectPay.mockReturnValue(true);
        const { navigation } = await renderOffer({ paymentInFlight: true });
        expect(button('general.proceed').props.disabled).toBe(true);

        await proceed();

        expect(decodeOffer).not.toHaveBeenCalled();
        expect(navigation.navigate).not.toHaveBeenCalled();
    });

    // The review screen only re-checks offer blockers, so this guard is
    // what keeps a zero amount from reaching an amountless offer (#4972)
    describe.each([true, false])(
        'with supportsOffersDirectPay %s',
        (directPay) => {
            it.each(['0', '', 0])(
                'rejects amount %p before decoding or fetching',
                async (satAmount) => {
                    supportsOffersDirectPay.mockReturnValue(directPay);
                    const { navigation, TransactionsStore, InvoicesStore } =
                        await renderOffer({ satAmount });

                    await proceed();

                    expect(errorShown()).toBe(
                        'views.Send.payBolt12.specifyAmount'
                    );
                    expect(button('general.proceed').props.disabled).toBe(
                        false
                    );
                    expect(decodeOffer).not.toHaveBeenCalled();
                    expect(fetchInvoiceFromOffer).not.toHaveBeenCalled();
                    expect(InvoicesStore.getPayReq).not.toHaveBeenCalled();
                    expect(
                        TransactionsStore.sendPayment
                    ).not.toHaveBeenCalled();
                    expect(navigation.navigate).not.toHaveBeenCalled();
                }
            );
        }
    );

    it('rejects an amount never entered, before decoding', async () => {
        supportsOffersDirectPay.mockReturnValue(true);
        const TransactionsStore = { paymentInFlight: false };
        const { navigation } = await renderView({
            params: {
                destination: offer,
                bolt12: offer,
                transactionType: 'BOLT 12',
                isValid: true
            },
            TransactionsStore
        });

        await proceed();

        expect(errorShown()).toBe('views.Send.payBolt12.specifyAmount');
        expect(decodeOffer).not.toHaveBeenCalled();
        expect(navigation.navigate).not.toHaveBeenCalled();
    });

    it('reports a missing offer before checking the amount', async () => {
        supportsOffersDirectPay.mockReturnValue(true);
        const { navigation } = await renderOffer({
            bolt12: '',
            satAmount: '0'
        });

        await proceed();

        expect(errorShown()).toBe('views.Send.payBolt12.offerFetchFailure');
        expect(decodeOffer).not.toHaveBeenCalled();
        expect(navigation.navigate).not.toHaveBeenCalled();
    });

    it('rejects input that is not an offer without calling the backend', async () => {
        supportsOffersDirectPay.mockReturnValue(true);
        const { navigation } = await renderOffer({
            bolt12: 'bitcoin:?sp=sp1qabc'
        });

        await proceed();

        expect(errorShown()).toBe('views.Send.payBolt12.invalidOffer');
        expect(button('general.proceed').props.disabled).toBe(false);
        expect(decodeOffer).not.toHaveBeenCalled();
        expect(navigation.navigate).not.toHaveBeenCalled();
    });

    // the invoice here fails to decode: PaymentRequest shows that error
    it('fetches an invoice for PaymentRequest on a backend without direct offer pay', async () => {
        supportsOffersDirectPay.mockReturnValue(false);
        fetchInvoiceFromOffer.mockResolvedValue({ invoice: 'lnbcrt1...' });
        const { navigation, TransactionsStore, InvoicesStore } =
            await renderOffer();

        // the fee limit is set on PaymentRequest on this backend
        expect(hosts('FeeLimit')).toHaveLength(0);
        await proceed();

        expect(decodeOffer).not.toHaveBeenCalled();
        expect(fetchInvoiceFromOffer).toHaveBeenCalledWith(
            offer,
            2500,
            '45',
            '100'
        );
        expect(InvoicesStore.getPayReq).toHaveBeenCalledWith('lnbcrt1...');
        expect(navigation.navigate).toHaveBeenCalledWith('PaymentRequest', {
            paymentRequest: 'lnbcrt1...'
        });
        expect(errorShown()).toBeUndefined();
        expect(TransactionsStore.sendPayment).not.toHaveBeenCalled();
    });

    it('opens PaymentRequest when the invoice is for the amount entered', async () => {
        supportsOffersDirectPay.mockReturnValue(false);
        fetchInvoiceFromOffer.mockResolvedValue({ invoice: 'lni1...' });
        const { navigation, InvoicesStore } = await renderOffer({
            decodedSats: 2500
        });

        await proceed();

        expect(InvoicesStore.getPayReq).toHaveBeenCalledWith('lni1...');
        // PaymentRequest decodes and pays the invoice that was checked
        expect(navigation.navigate).toHaveBeenCalledWith('PaymentRequest', {
            paymentRequest: 'lni1...'
        });
        expect(errorShown()).toBeUndefined();
    });

    it.each([250000, 2499, 0])(
        'refuses an invoice for %p sats when 2500 were entered',
        async (decodedSats) => {
            supportsOffersDirectPay.mockReturnValue(false);
            fetchInvoiceFromOffer.mockResolvedValue({ invoice: 'lni1...' });
            const { navigation, TransactionsStore, InvoicesStore } =
                await renderOffer({ decodedSats });

            await proceed();

            expect(InvoicesStore.getPayReq).toHaveBeenCalledWith('lni1...');
            expect(navigation.navigate).not.toHaveBeenCalled();
            expect(TransactionsStore.sendPayment).not.toHaveBeenCalled();
            expect(errorShown()).toBe(
                'views.Send.payBolt12.invoiceAmountMismatch'
            );
            expect(button('general.proceed').props.disabled).toBe(false);
        }
    );

    it.each([
        [
            'resolves without an invoice',
            () => fetchInvoiceFromOffer.mockResolvedValue({}),
            'views.Send.payBolt12.invoiceFetchFailure'
        ],
        [
            // a PascalCase code, so the assertion shows the message went
            // through errorToUserFriendly rather than being shown raw
            'rejects',
            () =>
                fetchInvoiceFromOffer.mockRejectedValue(
                    new Error('InvalidBech32')
                ),
            'Invalid bech32'
        ]
    ])(
        'shows an error and stays on Send when the invoice fetch %s',
        async (_case, mockFetch, message) => {
            supportsOffersDirectPay.mockReturnValue(false);
            mockFetch();
            const { navigation, TransactionsStore, InvoicesStore } =
                await renderOffer();

            await proceed();

            expect(fetchInvoiceFromOffer).toHaveBeenCalledTimes(1);
            expect(errorShown()).toBe(message);
            expect(button('general.proceed').props.disabled).toBe(false);
            expect(InvoicesStore.getPayReq).not.toHaveBeenCalled();
            expect(navigation.navigate).not.toHaveBeenCalled();
            expect(TransactionsStore.sendPayment).not.toHaveBeenCalled();
        }
    );
});

describe('Send Lightning lookup', () => {
    const params = {
        destination: 'lnbcrt1...',
        transactionType: 'Lightning',
        isValid: true
    };

    it('leaves the decode to PaymentRequest', async () => {
        const InvoicesStore = { getPayReq: jest.fn() };
        await renderView({ params, InvoicesStore });

        expect(InvoicesStore.getPayReq).not.toHaveBeenCalled();
    });

    it('opens PaymentRequest with the payment request shown', async () => {
        const InvoicesStore = { getPayReq: jest.fn() };
        const { navigation } = await renderView({ params, InvoicesStore });

        await fireEvent.press(button('views.Send.lookup'));

        expect(navigation.navigate).toHaveBeenCalledWith('PaymentRequest', {
            paymentRequest: 'lnbcrt1...'
        });
        expect(InvoicesStore.getPayReq).not.toHaveBeenCalled();
    });
});

describe('Send mount', () => {
    it('refreshes the lightning balance on mount without awaiting settings', async () => {
        const navigation = {
            navigate: jest.fn(),
            addListener: jest.fn(() => jest.fn())
        };
        const getLightningBalance = jest.fn();
        // never resolves: the refresh must be kicked off before settings load
        await render(
            <Send
                {...({
                    navigation,
                    route: { params: {} },
                    BalanceStore: {
                        lightningBalance: 0,
                        getLightningBalance
                    },
                    ContactStore: { contacts: [] },
                    InvoicesStore: {},
                    ModalStore: {},
                    NodeInfoStore: {},
                    SettingsStore: {
                        implementation: 'lnd',
                        settings: {},
                        getSettings: jest.fn(() => new Promise(() => {}))
                    },
                    TransactionsStore: {},
                    UTXOsStore: {}
                } as any)}
            />
        );

        expect(getLightningBalance).toHaveBeenCalledWith(true);
    });
});

describe('Send payment in flight notice', () => {
    const CHECKING = 'components.PaymentInFlightNotice.checking';
    const supportsKeysend = BackendUtils.supportsKeysend as jest.Mock;

    afterEach(() => supportsKeysend.mockReturnValue(false));

    it('explains the disabled keysend control while an earlier payment is checked', async () => {
        supportsKeysend.mockReturnValue(true);
        await renderView({
            params: {
                destination: '02' + 'ab'.repeat(32),
                transactionType: 'Keysend',
                isValid: true
            },
            TransactionsStore: { paymentInFlight: true }
        });

        expect(screen.getByText(CHECKING)).toBeOnTheScreen();
    });

    it('explains the disabled BOLT 12 Proceed while an earlier payment is checked', async () => {
        await renderView({
            params: {
                destination:
                    'lno1qgsyxjtl6luzd9t3pr62xr7eemp6awnejusgf6gw45q75vcfqqqqqqq',
                transactionType: 'BOLT 12',
                isValid: true
            },
            TransactionsStore: { paymentInFlight: true }
        });

        expect(screen.getByText(CHECKING)).toBeOnTheScreen();
        expect(isProceedDisabled()).toBe(true);
    });

    it('shows no notice when no payment is in flight', async () => {
        await renderView({
            params: {
                destination:
                    'lno1qgsyxjtl6luzd9t3pr62xr7eemp6awnejusgf6gw45q75vcfqqqqqqq',
                transactionType: 'BOLT 12',
                isValid: true
            },
            TransactionsStore: { paymentInFlight: false }
        });

        expect(screen.queryByText(CHECKING)).not.toBeOnTheScreen();
    });
});

describe('Send keysend fee limit', () => {
    afterEach(() => {
        (BackendUtils.supportsKeysend as jest.Mock).mockReturnValue(false);
        (BackendUtils.supportsAMP as jest.Mock).mockReturnValue(false);
    });

    it('sends the default fee percentage when percent mode is picked without retyping it', async () => {
        (BackendUtils.supportsKeysend as jest.Mock).mockReturnValue(true);
        const TransactionsStore = {
            paymentInFlight: false,
            sendPayment: jest.fn()
        };
        await renderView({
            params: {
                destination: '02' + 'cd'.repeat(32),
                transactionType: 'Keysend',
                isValid: true
            },
            TransactionsStore,
            settings: { payments: { defaultFeePercentage: '0.5' } }
        });

        await enterAmount('1000', 1000);
        // what FeeLimit reports when its percent field is tapped
        const feeLimit = hosts('FeeLimit')[0];
        await fireEvent(feeLimit, 'feeLimitSatChange', '5');
        await fireEvent(feeLimit, 'feeOptionChange', 'percent');
        await fireEvent.press(button('general.send'));

        expect(TransactionsStore.sendPayment).toHaveBeenCalledWith(
            expect.objectContaining({
                amount: '1000',
                fee_limit_sat: '5',
                max_fee_percent: '0.5'
            })
        );
    });

    const PUBKEY = '02' + 'cd'.repeat(32);
    // a keysend of `amount` sats, after FeeLimit reports `feeLimit`
    const sendKeysend = async (
        amount: number,
        feeLimit: string,
        amp = false
    ) => {
        (BackendUtils.supportsKeysend as jest.Mock).mockReturnValue(true);
        (BackendUtils.supportsAMP as jest.Mock).mockReturnValue(amp);
        const TransactionsStore = {
            paymentInFlight: false,
            sendPayment: jest.fn()
        };
        await renderView({
            params: {
                destination: PUBKEY,
                transactionType: 'Keysend',
                isValid: true
            },
            TransactionsStore
        });
        await enterAmount(String(amount), amount);
        if (amp) {
            // the AMP toggle is the last switch of the keysend form
            const ampSwitch = hosts('Switch').at(-1)!;
            expect(ampSwitch.props.value).toBe(false);
            await fireEvent(ampSwitch, 'valueChange', true);
        }
        // what FeeLimit reports when its fixed field is cleared or typed in
        await fireEvent(hosts('FeeLimit')[0], 'feeLimitSatChange', feeLimit);
        await fireEvent.press(button('general.send'));
        return TransactionsStore.sendPayment;
    };

    it.each([
        // 5% of the amount above 1,000 sats, the whole amount up to it
        [5000, '250'],
        [800, '800']
    ])(
        'sends the default routing fee for %s sats when the fee limit is cleared',
        async (amount, defaultFee) => {
            const sendPayment = await sendKeysend(amount, '');

            expect(sendPayment).toHaveBeenCalledTimes(1);
            expect(sendPayment).toHaveBeenCalledWith(
                expect.objectContaining({
                    amount: String(amount),
                    pubkey: PUBKEY,
                    fee_limit_sat: defaultFee
                })
            );
        }
    );

    it('sends the default routing fee for an AMP keysend with the fee limit cleared', async () => {
        const sendPayment = await sendKeysend(5000, '', true);

        expect(sendPayment).toHaveBeenCalledWith(
            expect.objectContaining({ amp: true, fee_limit_sat: '250' })
        );
    });

    it.each(['0', '30'])(
        'sends an entered fee limit of %s as it is',
        async (feeLimit) => {
            const sendPayment = await sendKeysend(5000, feeLimit);

            expect(sendPayment).toHaveBeenCalledWith(
                expect.objectContaining({ fee_limit_sat: feeLimit })
            );
        }
    );
});

describe('Send keysend slide to pay', () => {
    const supportsKeysend = BackendUtils.supportsKeysend as jest.Mock;
    const PUBKEY = '02' + 'ef'.repeat(32);

    beforeEach(() => supportsKeysend.mockReturnValue(true));
    afterEach(() => supportsKeysend.mockReturnValue(false));

    const renderKeysend = async (paymentInFlight = false) => {
        const TransactionsStore = { paymentInFlight, sendPayment: jest.fn() };
        const { navigation } = await renderView({
            params: {
                destination: PUBKEY,
                transactionType: 'Keysend',
                isValid: true
            },
            TransactionsStore,
            storeSettings: { payments: { slideToPayThreshold: 1000 } },
            lightningBalance: 100000
        });
        return { TransactionsStore, navigation };
    };

    const swipeButton = () => hosts('SwipeButton')[0];

    it('shows the swipe button at the threshold, without a side margin of its own', async () => {
        await renderKeysend();
        await enterAmount('1000', 1000);

        expect(swipeButton()).toBeDefined();
        expect(button('general.send')).toBeUndefined();
        // the ScrollView already pads the sides
        expect(swipeButton().props.containerStyle).toEqual(
            expect.objectContaining({ marginHorizontal: 0 })
        );
        expect(swipeButton().props.disabled).toBe(false);
    });

    it('sends the keysend payment when the swipe completes', async () => {
        const { TransactionsStore, navigation } = await renderKeysend();
        await enterAmount('5000', 5000);

        swipeButton().props.onSwipeSuccess();

        expect(TransactionsStore.sendPayment).toHaveBeenCalledWith(
            expect.objectContaining({ amount: '5000', pubkey: PUBKEY })
        );
        expect(navigation.navigate).toHaveBeenCalledWith('SendingLightning');
    });

    it('shows the Send button below the threshold', async () => {
        await renderKeysend();
        await enterAmount('999', 999);

        expect(swipeButton()).toBeUndefined();
        expect(button('general.send').props.disabled).toBe(false);
    });

    it('disables the swipe button while a payment is in flight', async () => {
        await renderKeysend(true);
        await enterAmount('5000', 5000);

        expect(swipeButton().props.disabled).toBe(true);
    });
});

describe('Send keysend on embedded LND', () => {
    const supportsKeysend = BackendUtils.supportsKeysend as jest.Mock;
    const PUBKEY = '02' + 'ef'.repeat(32);
    const GETTING_READY = 'views.PaymentRequest.lndGettingReady';

    beforeEach(() => supportsKeysend.mockReturnValue(true));
    afterEach(() => supportsKeysend.mockReturnValue(false));

    const renderKeysend = (
        isLightningReadyToSend: jest.Mock,
        implementation = 'embedded-lnd'
    ) =>
        renderView({
            params: {
                destination: PUBKEY,
                transactionType: 'Keysend',
                isValid: true
            },
            TransactionsStore: { paymentInFlight: false },
            storeSettings: { payments: { slideToPayThreshold: 1000 } },
            lightningBalance: 100000,
            implementation,
            isLightningReadyToSend
        });

    const swipeButton = () => hosts('SwipeButton')[0];

    it('disables the Send button while Lightning is not ready to send', async () => {
        const { unmount } = await renderKeysend(
            jest.fn().mockResolvedValue(false)
        );
        await enterAmount('999', 999);
        await flush();

        expect(screen.getByText(GETTING_READY)).toBeOnTheScreen();
        expect(button('general.send').props.disabled).toBe(true);
        await unmount();
    });

    it('disables slide to pay while Lightning is not ready to send', async () => {
        const { unmount } = await renderKeysend(
            jest.fn().mockResolvedValue(false)
        );
        await enterAmount('5000', 5000);
        await flush();

        expect(screen.getByText(GETTING_READY)).toBeOnTheScreen();
        expect(swipeButton().props.disabled).toBe(true);
        await unmount();
    });

    it('enables both controls once Lightning is ready to send', async () => {
        await renderKeysend(jest.fn().mockResolvedValue(true));
        await enterAmount('999', 999);
        await flush();

        expect(screen.queryByText(GETTING_READY)).not.toBeOnTheScreen();
        expect(button('general.send').props.disabled).toBe(false);

        await enterAmount('5000', 5000);
        expect(swipeButton().props.disabled).toBe(false);
    });

    it('does not wait on other backends', async () => {
        const isReady = jest.fn();
        await renderKeysend(isReady, 'lnd');
        await enterAmount('999', 999);
        await flush();

        expect(button('general.send').props.disabled).toBe(false);
        expect(isReady).not.toHaveBeenCalled();
    });

    it('stops polling when the destination stops being a keysend one', async () => {
        const ref = React.createRef<any>();
        const isReady = jest.fn().mockResolvedValue(false);
        await render(
            <Send
                {...({
                    navigation: {
                        navigate: jest.fn(),
                        addListener: jest.fn(() => jest.fn())
                    },
                    route: {
                        params: {
                            destination: PUBKEY,
                            transactionType: 'Keysend',
                            isValid: true
                        }
                    },
                    BalanceStore: {
                        confirmedBlockchainBalance: 0,
                        totalBlockchainBalanceAccounts: 0,
                        lightningBalance: 100000,
                        getLightningBalance: jest.fn()
                    },
                    ContactStore: { contacts: [] },
                    InvoicesStore: {},
                    ModalStore: {},
                    NodeInfoStore: {
                        supportsOffers: true,
                        isLightningReadyToSend: isReady
                    },
                    SettingsStore: {
                        implementation: 'embedded-lnd',
                        settings: {},
                        getSettings: jest.fn(async () => ({}))
                    },
                    SwapStore: {
                        fetchSwapFeesForShortcut: jest.fn(),
                        canReverseSwap: jest.fn(() => false)
                    },
                    TransactionsStore: { paymentInFlight: false },
                    UTXOsStore: {}
                } as any)}
                ref={ref}
            />
        );
        await flush();
        expect(isReady).toHaveBeenCalled();

        await act(async () =>
            ref.current.setState({ transactionType: 'On-chain' })
        );
        await flush();
        await flush();
        const callsAfterSwitch = isReady.mock.calls.length;
        await flush();
        await flush();
        await flush();
        expect(isReady).toHaveBeenCalledTimes(callsAfterSwitch);

        // coming back to a keysend destination starts polling again
        await act(async () =>
            ref.current.setState({ transactionType: 'Keysend' })
        );
        await flush();
        await flush();
        expect(isReady.mock.calls.length).toBeGreaterThan(callsAfterSwitch);

        await act(async () => ref.current.setState({ transactionType: null }));
        await flush();
        await flush();
    });

    it('makes no readiness calls for a send that is not keysend', async () => {
        const isReady = jest.fn();
        await renderView({
            lightningBalance: 100000,
            implementation: 'embedded-lnd',
            isLightningReadyToSend: isReady
        });
        await flush();

        expect(isReady).not.toHaveBeenCalled();
    });
});

describe('Send NFC scan', () => {
    afterEach(() => (NfcManager.isSupported as jest.Mock).mockReset());

    it('asks for the pay record of a tag that can also be withdrawn from', async () => {
        (NfcManager.isSupported as jest.Mock).mockResolvedValue(true);
        (scanNfcTag as jest.Mock).mockResolvedValue(undefined);
        await renderView();
        // Header is mocked, so draw its buttons on their own
        await render(hosts('Header')[0].props.rightComponent);

        await fireEvent.press(hosts('NFC')[0]);

        expect(scanNfcTag).toHaveBeenCalledWith(expect.anything(), 'pay');
    });
});

describe('Send swap shortcut', () => {
    afterEach(() => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(true);
        (BackendUtils.supportsOnchainBatching as jest.Mock).mockReturnValue(
            false
        );
        (BackendUtils.supportsKeysend as jest.Mock).mockReturnValue(false);
    });

    const swappable = () => ({
        fetchSwapFeesForShortcut: jest.fn(),
        canReverseSwap: jest.fn(() => true)
    });

    const keysendParams = {
        destination: '02' + 'cd'.repeat(32),
        transactionType: 'Keysend',
        isValid: true
    };

    // Header is mocked, so draw its buttons on their own
    const swapShortcut = async () => {
        await render(hosts('Header')[0].props.rightComponent);
        return screen.queryByTestId('send-swap-shortcut');
    };

    it('fetches swap rates once an on-chain amount is entered', async () => {
        const { SwapStore } = await renderView();
        expect(SwapStore.fetchSwapFeesForShortcut).not.toHaveBeenCalled();

        await enterAmount('50000', 50000);

        expect(SwapStore.fetchSwapFeesForShortcut).toHaveBeenCalled();
    });

    // such a backend hides the amount input, but a bitcoin: URI can still
    // hand Send an address with an amount
    const onchainRequest = {
        destination: 'bcrt1qexample',
        transactionType: 'On-chain',
        isValid: true,
        satAmount: '50000'
    };

    it('fetches swap rates for an on-chain request with an amount', async () => {
        const { SwapStore } = await renderView({ params: onchainRequest });

        expect(SwapStore.fetchSwapFeesForShortcut).toHaveBeenCalled();
    });

    it('fetches no swap rates on a backend without on-chain sends', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(false);
        const { SwapStore } = await renderView({ params: onchainRequest });

        expect(SwapStore.fetchSwapFeesForShortcut).not.toHaveBeenCalled();
    });

    it('fetches no swap rates for a keysend', async () => {
        (BackendUtils.supportsKeysend as jest.Mock).mockReturnValue(true);
        const { SwapStore } = await renderView({ params: keysendParams });

        await enterAmount('50000', 50000);

        expect(SwapStore.fetchSwapFeesForShortcut).not.toHaveBeenCalled();
    });

    it('opens Swaps with the address and amount for a reverse swap', async () => {
        const SwapStore = swappable();
        const { navigation } = await renderView({ SwapStore });
        await enterAmount('50000', 50000);

        expect(SwapStore.canReverseSwap).toHaveBeenLastCalledWith(50000, '');
        await fireEvent.press((await swapShortcut())!);

        expect(navigation.navigate).toHaveBeenCalledWith('Swaps', {
            initialInvoice: 'bcrt1qexample',
            initialAmountSats: '50000',
            initialReverse: true,
            initialFee: ''
        });
    });

    it('passes the entered fee rate to the range check and Swaps', async () => {
        const SwapStore = swappable();
        const { navigation } = await renderView({
            SwapStore,
            params: {
                destination: 'bcrt1qexample',
                transactionType: 'On-chain',
                isValid: true,
                fee: '12'
            }
        });
        await enterAmount('50000', 50000);

        expect(SwapStore.canReverseSwap).toHaveBeenLastCalledWith(50000, '12');
        await fireEvent.press((await swapShortcut())!);
        expect(navigation.navigate).toHaveBeenCalledWith(
            'Swaps',
            expect.objectContaining({ initialFee: '12' })
        );
    });

    it('hides the shortcut when the amount cannot be swapped', async () => {
        await renderView();
        await enterAmount('50000', 50000);

        expect(await swapShortcut()).toBeNull();
    });

    it('hides the shortcut with send max on', async () => {
        await renderView({ SwapStore: swappable() });
        await enterAmount('50000', 50000);
        await turnSendMaxOn();

        expect(await swapShortcut()).toBeNull();
    });

    it('hides the shortcut once another output is added', async () => {
        (BackendUtils.supportsOnchainBatching as jest.Mock).mockReturnValue(
            true
        );
        await renderView({ SwapStore: swappable() });
        await enterAmount('50000', 50000);
        await fireEvent.press(
            screen.getByRole('button', { name: 'views.Send.addOutput' })
        );

        expect(await swapShortcut()).toBeNull();
    });

    it('hides the shortcut for a fractional sat amount', async () => {
        await renderView({ SwapStore: swappable() });
        await enterAmount('50000.5', 50000.5);

        expect(await swapShortcut()).toBeNull();
    });

    it('hides the shortcut on a backend without on-chain sends', async () => {
        await renderView({ SwapStore: swappable(), params: onchainRequest });
        // control: the request alone shows the shortcut
        expect(await swapShortcut()).not.toBeNull();

        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(false);
        await renderView({ SwapStore: swappable(), params: onchainRequest });

        expect(await swapShortcut()).toBeNull();
    });

    it('hides the shortcut for a keysend', async () => {
        (BackendUtils.supportsKeysend as jest.Mock).mockReturnValue(true);
        await renderView({ SwapStore: swappable(), params: keysendParams });
        await enterAmount('50000', 50000);

        expect(await swapShortcut()).toBeNull();
    });
});

describe('Send scanNfc', () => {
    const ModalStore = {};
    let navigation: any;

    const renderWithRef = async (settings: any = {}) => {
        const ref = React.createRef<any>();
        navigation = {
            navigate: jest.fn(),
            addListener: jest.fn(() => jest.fn())
        };
        await render(
            <Send
                ref={ref}
                {...({
                    navigation,
                    route: { params: {} },
                    BalanceStore: {
                        lightningBalance: 0,
                        getLightningBalance: jest.fn()
                    },
                    ContactStore: { contacts: [] },
                    InvoicesStore: {},
                    ModalStore,
                    NodeInfoStore: {},
                    SettingsStore: {
                        implementation: 'lnd',
                        settings,
                        getSettings: jest.fn(async () => ({}))
                    },
                    SwapStore: {
                        fetchSwapFeesForShortcut: jest.fn(),
                        canReverseSwap: jest.fn(() => false)
                    },
                    TransactionsStore: {},
                    UTXOsStore: {}
                } as any)}
            />
        );
        return ref.current;
    };

    beforeEach(() => {
        (BackendUtils.supportsCashuWallet as jest.Mock).mockReturnValue(true);
        mockCashuStore.cdkInitialized = true;
        (scanNfcTag as jest.Mock).mockReset().mockResolvedValue(undefined);
        (payViaNfcTap as jest.Mock).mockReset();
    });

    afterEach(() => {
        (BackendUtils.supportsCashuWallet as jest.Mock).mockReturnValue(false);
        mockCashuStore.cdkInitialized = false;
    });

    it('skips CREQ tap-to-pay when the backend has no ecash wallet', async () => {
        (BackendUtils.supportsCashuWallet as jest.Mock).mockReturnValue(false);
        const send = await renderWithRef();

        await act(() => send.scanNfc());

        expect(payViaNfcTap).not.toHaveBeenCalled();
        expect(scanNfcTag).toHaveBeenCalledWith(ModalStore, 'pay');
    });

    it('skips CREQ tap-to-pay before CDK is initialized', async () => {
        mockCashuStore.cdkInitialized = false;
        const send = await renderWithRef();

        await act(() => send.scanNfc());

        expect(payViaNfcTap).not.toHaveBeenCalled();
        expect(scanNfcTag).toHaveBeenCalledWith(ModalStore, 'pay');
    });

    it('alerts after a successful CREQ payment', async () => {
        const alertSpy = jest
            .spyOn(Alert, 'alert')
            .mockImplementation(() => void 0);
        (payViaNfcTap as jest.Mock).mockResolvedValue({
            status: 'paid',
            amount: 21
        });
        const send = await renderWithRef();

        await act(() => send.scanNfc());

        expect(payViaNfcTap).toHaveBeenCalledWith(ModalStore, mockCashuStore, {
            limit: 10000
        });
        expect(alertSpy).toHaveBeenCalledWith(
            'general.success',
            '21 general.sats'
        );
        expect(scanNfcTag).not.toHaveBeenCalled();
        alertSpy.mockRestore();
    });

    it('routes other tag content from the same tap', async () => {
        (payViaNfcTap as jest.Mock).mockResolvedValue({
            status: 'read',
            text: 'lnurlw://example.com/withdraw'
        });
        const send = await renderWithRef();
        send.validateAddress = jest.fn();

        await act(() => send.scanNfc());

        expect(send.validateAddress).toHaveBeenCalledWith(
            'lnurlw://example.com/withdraw'
        );
        // no second NFC session
        expect(scanNfcTag).not.toHaveBeenCalled();
    });

    it('passes the tap-to-pay limit from the payments settings', async () => {
        (payViaNfcTap as jest.Mock).mockResolvedValue({ status: 'cancelled' });
        const send = await renderWithRef({ payments: { tapToPayLimit: 0 } });

        await act(() => send.scanNfc());

        expect(payViaNfcTap).toHaveBeenCalledWith(ModalStore, mockCashuStore, {
            limit: 0
        });
    });

    it('opens CREQPayment to confirm a request above the limit', async () => {
        const creqParams = { amount: 50000, unit: 'sat' };
        (payViaNfcTap as jest.Mock).mockResolvedValue({
            status: 'confirm',
            creqParams,
            creqString: 'CREQB1QYQQSE',
            invoice: 'LNBC500U1XYZ'
        });
        const send = await renderWithRef();

        await act(() => send.scanNfc());

        expect(navigation.navigate).toHaveBeenCalledWith('CREQPayment', {
            creqParams,
            creqString: 'CREQB1QYQQSE',
            invoice: 'LNBC500U1XYZ'
        });
    });

    it('alerts CREQ failures, which have no destination to show under', async () => {
        const alertSpy = jest
            .spyOn(Alert, 'alert')
            .mockImplementation(() => void 0);
        (payViaNfcTap as jest.Mock).mockResolvedValue({
            status: 'failed',
            error: 'utils.NFCUtils.tokenNotDelivered',
            tokenSaved: true
        });
        const send = await renderWithRef();

        await act(() => send.scanNfc());

        expect(alertSpy).toHaveBeenCalledWith(
            'general.error',
            'utils.NFCUtils.tokenNotDelivered'
        );
        expect(scanNfcTag).not.toHaveBeenCalled();
        alertSpy.mockRestore();
    });

    it.each([
        ['a cancelled tap', { status: 'cancelled' }],
        ['an empty tag', { status: 'read' }]
    ])('does nothing after %s', async (_, result) => {
        (payViaNfcTap as jest.Mock).mockResolvedValue(result);
        const send = await renderWithRef();
        send.validateAddress = jest.fn();

        await act(() => send.scanNfc());

        expect(send.validateAddress).not.toHaveBeenCalled();
        expect(send.state.error_msg).toBeFalsy();
        expect(scanNfcTag).not.toHaveBeenCalled();
    });
});

describe('Send NFC modal', () => {
    const renderWithModal = async (closesDialog: boolean) => {
        const ref = React.createRef<any>();
        const navigation = {
            navigate: jest.fn(),
            pop: jest.fn(),
            addListener: jest.fn(() => jest.fn())
        };
        const ModalStore = {
            showAndroidNfcModal: true,
            closeVisibleModalDialog: jest.fn(() => closesDialog),
            toggleAndroidNfcModal: jest.fn()
        };
        await render(
            <Send
                ref={ref}
                {...({
                    navigation,
                    route: { params: {} },
                    BalanceStore: {
                        lightningBalance: 0,
                        getLightningBalance: jest.fn()
                    },
                    ContactStore: { contacts: [] },
                    InvoicesStore: {},
                    ModalStore,
                    NodeInfoStore: {},
                    SettingsStore: {
                        implementation: 'lnd',
                        settings: {},
                        getSettings: jest.fn(async () => ({}))
                    },
                    TransactionsStore: {},
                    UTXOsStore: {}
                } as any)}
            />
        );
        return { send: ref.current, navigation, ModalStore };
    };

    it('closes an open modal on back instead of leaving Send', async () => {
        const { send, navigation, ModalStore } = await renderWithModal(true);

        expect(send.backPressed()).toBe(true);

        expect(ModalStore.closeVisibleModalDialog).toHaveBeenCalled();
        expect(navigation.pop).not.toHaveBeenCalled();
    });

    it('leaves Send on back when no modal is open', async () => {
        const { send, navigation } = await renderWithModal(false);

        expect(send.backPressed()).toBe(true);

        expect(navigation.pop).toHaveBeenCalled();
    });

    it('hides the NFC modal when Send unmounts', async () => {
        const { ModalStore } = await renderWithModal(false);

        await act(() => screen.unmount());

        expect(ModalStore.toggleAndroidNfcModal).toHaveBeenCalledWith(false);
    });
});

describe('Send unreadable QR amount warning', () => {
    const WARNING = 'general.qrAmountUnreadable';
    const warningMessages = () =>
        hosts('WarningMessage').map((n) => n.props.message);

    it('shows a warning when mounted with an unreadable BIP21 amount', async () => {
        await renderView({
            params: {
                destination: 'bcrt1qexample',
                transactionType: 'On-chain',
                isValid: true,
                amountUnreadable: true
            }
        });

        expect(warningMessages()).toContain(WARNING);
    });

    it('does not show the warning when the amount was not flagged as unreadable', async () => {
        await renderView();

        expect(warningMessages()).not.toContain(WARNING);
    });

    it('keeps the warning when the same destination is validated again without an amount', async () => {
        const { navigation, BalanceStore, SwapStore } = await renderView({
            params: {
                destination: 'bcrt1qexample',
                transactionType: 'On-chain',
                isValid: true,
                amountUnreadable: true
            }
        });
        const props = {
            navigation,
            BalanceStore,
            ContactStore: { contacts: [] },
            InvoicesStore: {},
            ModalStore: {},
            NodeInfoStore: { supportsOffers: true },
            SettingsStore: {
                implementation: 'lnd',
                settings: {},
                getSettings: jest.fn(async () => ({}))
            },
            SwapStore,
            TransactionsStore: {},
            UTXOsStore: {}
        };

        await screen.rerender(
            <Send
                {...({
                    ...props,
                    route: {
                        params: {
                            destination: 'bcrt1qexample',
                            transactionType: 'On-chain',
                            isValid: true
                        }
                    }
                } as any)}
            />
        );

        expect(warningMessages()).toContain(WARNING);
    });

    it('clears the warning when a valid amount or a new destination arrives', async () => {
        (getRawAmountFromSats as jest.Mock).mockImplementation((sats) => ({
            amount: String(sats)
        }));
        const { navigation, BalanceStore, SwapStore } = await renderView({
            params: {
                destination: 'bcrt1qexample',
                transactionType: 'On-chain',
                isValid: true,
                amountUnreadable: true
            }
        });
        const props = {
            navigation,
            BalanceStore,
            ContactStore: { contacts: [] },
            InvoicesStore: {},
            ModalStore: {},
            NodeInfoStore: { supportsOffers: true },
            SettingsStore: {
                implementation: 'lnd',
                settings: {},
                getSettings: jest.fn(async () => ({}))
            },
            SwapStore,
            TransactionsStore: {},
            UTXOsStore: {}
        };

        await screen.rerender(
            <Send
                {...({
                    ...props,
                    route: {
                        params: {
                            destination: 'bcrt1qexample',
                            satAmount: '50000',
                            transactionType: 'On-chain',
                            isValid: true
                        }
                    }
                } as any)}
            />
        );
        expect(warningMessages()).not.toContain(WARNING);

        // Scanning an unreadable amount for the same destination shows the
        // warning again and clears the previous amount
        await screen.rerender(
            <Send
                {...({
                    ...props,
                    route: {
                        params: {
                            destination: 'bcrt1qexample',
                            amountUnreadable: true,
                            transactionType: 'On-chain',
                            isValid: true
                        }
                    }
                } as any)}
            />
        );
        expect(warningMessages()).toContain(WARNING);
        expect(amountInput().props.amount).toBe('');

        // A different destination without an unreadable amount clears it
        await screen.rerender(
            <Send
                {...({
                    ...props,
                    route: {
                        params: {
                            destination: 'bcrt1qother',
                            transactionType: 'On-chain',
                            isValid: true
                        }
                    }
                } as any)}
            />
        );
        expect(warningMessages()).not.toContain(WARNING);
    });
});
