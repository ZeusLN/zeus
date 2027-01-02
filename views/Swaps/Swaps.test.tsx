jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => ({ Icon: 'Icon' }));
jest.mock('react-native-blob-util', () => ({}));
jest.mock('../../stores/Stores', () => ({
    nodeInfoStore: { nodeInfo: {} },
    unitsStore: { resetUnits: jest.fn() }
}));
jest.mock('@react-native-documents/picker', () => ({
    saveDocuments: jest.fn()
}));
jest.mock('../../storage', () => ({
    __esModule: true,
    default: { getItem: jest.fn().mockResolvedValue('rescue words') }
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => {}),
    removeItem: jest.fn(async () => {})
}));
jest.mock('../../utils/LocaleUtils');
jest.mock('../../utils/ThemeUtils', () => ({ themeColor: () => '#000' }));
jest.mock('../../utils/NavigationUtils', () => ({
    reAuthNavigation: jest.fn()
}));
jest.mock('../../utils/BackendUtils', () => ({
    supportsFlowLSP: () => false,
    supportsOnchainSends: () => true
}));
// every address passes unless a test turns on the real network check
let mockCheckAddresses = false;
jest.mock('../../utils/AddressUtils', () => ({
    isAddressForNodeNetwork: (address: string) =>
        !mockCheckAddresses ||
        jest
            .requireActual('../../utils/AddressUtils')
            .default.isAddressForNodeNetwork(address),
    isValidLightningPaymentRequest: () => true
}));
jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/KeyValue', () => 'KeyValue');
jest.mock('../../components/Amount', () => 'Amount');
jest.mock('../../components/Button', () => 'Button');
jest.mock('../../components/Text', () => 'Text');
jest.mock('../../components/AddressInput', () => 'AddressInput');
jest.mock('../../components/AmountInput', () => 'AmountInput');
jest.mock('../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../components/OnchainFeeInput', () => 'OnchainFeeInput');
jest.mock('../../components/ModalBox', () => 'ModalBox');
jest.mock('../../components/Switch', () => 'Switch');
jest.mock('../../components/SuccessErrorMessage', () => ({
    ErrorMessage: 'ErrorMessage',
    SuccessMessage: 'SuccessMessage',
    WarningMessage: 'WarningMessage'
}));
jest.mock('../../components/SVG/OnChainSvg', () => 'OnChainSvg');
jest.mock('../../components/SVG/LightningSvg', () => 'LightningSvg');
jest.mock('../../assets/images/SVG/Arrow_down.svg', () => 'ArrowDown');
jest.mock('../../assets/images/SVG/Caret Down.svg', () => 'CaretDown');
jest.mock('../../assets/images/SVG/Caret Right.svg', () => 'CaretRight');
jest.mock(
    '../../assets/images/SVG/ExchangeBitcoin.svg',
    () => 'ExchangeBitcoin'
);
jest.mock('../../assets/images/SVG/ExchangeFiat.svg', () => 'ExchangeFiat');
jest.mock('../../assets/images/SVG/History.svg', () => 'History');
jest.mock('../../assets/images/SVG/Key.svg', () => 'KeyIcon');

import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import Swaps from './index';
import { reverseClaimMinerFee } from '../../utils/FeeUtils';
import { nodeInfoStore } from '../../stores/Stores';

// the navigator's listeners and the props of the last render, so tests
// can blur the screen and render it again with new route params
let listeners: { [event: string]: () => void } = {};
let viewProps: any;

// A reverse swap with a 0.5% service fee, a 400 sat lockup fee and a 300
// sat claim quote. At 1 sat/vB the quote is kept, at 25 sat/vB the claim
// fee is raised to 25 x 152 = 3800 sats.
const renderView = async (
    mempoolFees: Promise<any>,
    claimQuote = 300,
    params: any = { initialReverse: true }
) => {
    const swapStore: any = {
        loading: false,
        apiError: '',
        subInfo: {
            fees: { percentage: 0.1, minerFees: 200 },
            limits: { minimal: 1000, maximal: 1000000 }
        },
        reverseInfo: {
            fees: {
                percentage: 0.5,
                minerFees: { claim: claimQuote, lockup: 400 }
            },
            limits: { minimal: 1000, maximal: 1000000 }
        },
        clearError: jest.fn(),
        getSwapFees: jest.fn(),
        getServiceProvider: 'Test host',
        createReverseSwap: jest.fn(),
        createSubmarineSwap: jest.fn()
    };
    swapStore.getReverseClaimMinerFee = (rate: unknown) =>
        reverseClaimMinerFee(swapStore.reverseInfo.fees.minerFees.claim, rate);

    listeners = {};
    viewProps = {
        navigation: {
            addListener: jest.fn((event: string, listener: () => void) => {
                listeners[event] = listener;
                return jest.fn();
            }),
            navigate: jest.fn()
        },
        SwapStore: swapStore,
        UnitsStore: { units: 'sats', getNextUnit: () => 'BTC' },
        InvoicesStore: {},
        FiatStore: { fiatRates: [] },
        SettingsStore: {
            settings: {},
            getSettings: jest.fn().mockResolvedValue({})
        },
        FeeStore: {
            getOnchainFeesviaMempool: jest.fn(() => mempoolFees)
        },
        NodeInfoStore: {
            testnet: false,
            flowLspNotConfigured: () => ({
                flowLspNotConfigured: true
            })
        },
        LSPStore: { resetFee: jest.fn() }
    };
    await render(<Swaps {...viewProps} route={{ params }} />);
    return swapStore;
};

const byType = (type: string): any[] =>
    screen.container.queryAll((n: any) => n.type === type);

const amountInputs = () => byType('AmountInput');
const sendInput = () => amountInputs()[0];
const receiveInput = () => amountInputs()[1];
const initiate = () =>
    byType('Button').find(
        (b: any) => b.props.title === 'views.Swaps.initiate'
    )!;

const setFeeRate = async (rate: string) => {
    const toggle = byType('KeyValue').find(
        (k: any) => k.props.keyValue === 'views.Swaps.setClaimFeeRate'
    )!;
    if (byType('OnchainFeeInput').length === 0) {
        await act(async () => fireEvent.press(toggle));
    }
    await act(async () => byType('OnchainFeeInput')[0].props.onChangeFee(rate));
};

const enter = async (field: any, sats: string) => {
    await act(async () => field.props.onAmountChange(sats, sats));
};

const address = () => byType('AddressInput')[0].props.value;

const enterAddress = async (text = 'bc1qdestination') => {
    await act(async () => byType('AddressInput')[0].props.onChangeText(text));
};

const mempool = (fastestFee: number) =>
    Promise.resolve({
        fastestFee,
        halfHourFee: fastestFee,
        hourFee: fastestFee,
        economyFee: fastestFee,
        minimumFee: fastestFee
    });

describe('Swaps reverse amounts and the claim fee rate', () => {
    beforeEach(() => {
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });
    afterEach(() => jest.restoreAllMocks());

    it('recalculates the receive amount when the rate changes after the send amount', async () => {
        const store = await renderView(mempool(1));
        await enterAddress();
        await enter(sendInput(), '100000');
        // 100000 - 500 - 400 - 300
        expect(receiveInput().props.amount).toBe('98800');

        await setFeeRate('25');

        // 100000 - 500 - 400 - 3800
        expect(sendInput().props.amount).toBe('100000');
        expect(receiveInput().props.amount).toBe('95300');

        await act(async () => initiate().props.onPress());
        expect(store.createReverseSwap).toHaveBeenCalledWith(
            'bc1qdestination',
            100000,
            '25',
            expect.anything()
        );
    });

    it('keeps the receive amount the user entered and raises the send amount', async () => {
        await renderView(mempool(1));
        await enter(receiveInput(), '98800');
        expect(sendInput().props.amount).toBe('100000');

        await setFeeRate('25');

        // (98800 + 400 + 3800) / 0.995, rounded up
        expect(receiveInput().props.amount).toBe('98800');
        expect(sendInput().props.amount).toBe('103518');
    });

    it('recalculates when the mempool rate arrives after the amount', async () => {
        let resolveFees: (fees: any) => void = () => {};
        await renderView(new Promise((resolve) => (resolveFees = resolve)));
        await enterAddress();
        // no rate yet: the host's quote is shown
        await enter(sendInput(), '100000');
        expect(receiveInput().props.amount).toBe('98800');

        await act(async () =>
            resolveFees({
                fastestFee: 25,
                halfHourFee: 25,
                hourFee: 25,
                economyFee: 25,
                minimumFee: 25
            })
        );

        expect(receiveInput().props.amount).toBe('95300');
        expect(initiate().props.disabled).toBe(false);
    });

    it('disables Initiate when the claim fee leaves nothing to receive', async () => {
        await renderView(mempool(1));
        await enterAddress();
        await enter(sendInput(), '5000');
        // 5000 - 25 - 400 - 300
        expect(receiveInput().props.amount).toBe('4275');
        expect(initiate().props.disabled).toBe(false);

        // 50 x 152 = 7600 sats
        await setFeeRate('50');

        expect(receiveInput().props.amount).toBe('');
        expect(initiate().props.disabled).toBe(true);
    });
});

describe('Swaps reverse claim address', () => {
    const MAINNET = 'bc1q7065ezyhcd3qtqlcvwcmp9t2weaxc4sguuvlwu';
    // MAINNET with the last character changed
    const BAD_CHECKSUM = 'bc1q7065ezyhcd3qtqlcvwcmp9t2weaxc4sguuvlwv';
    const TESTNET = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';

    const initiateDisabledFor = async (nodeInfo: any, claimAddress: string) => {
        (nodeInfoStore as any).nodeInfo = nodeInfo;
        await renderView(mempool(1));
        await enterAddress(claimAddress);
        await enter(sendInput(), '5000');
        return initiate().props.disabled;
    };

    beforeEach(() => {
        mockCheckAddresses = true;
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });
    afterEach(() => {
        mockCheckAddresses = false;
        (nodeInfoStore as any).nodeInfo = {};
        jest.restoreAllMocks();
    });

    it('enables Initiate for a mainnet address on a mainnet node', async () => {
        expect(await initiateDisabledFor({}, MAINNET)).toBe(false);
    });

    it('keeps Initiate disabled for a bc1 address with a bad checksum', async () => {
        expect(await initiateDisabledFor({}, BAD_CHECKSUM)).toBe(true);
    });

    it('keeps Initiate disabled for a testnet address on a mainnet node', async () => {
        expect(await initiateDisabledFor({}, TESTNET)).toBe(true);
    });

    it('keeps Initiate disabled for a testnet address on a regtest node', async () => {
        expect(await initiateDisabledFor({ isRegTest: true }, TESTNET)).toBe(
            true
        );
    });
});

describe('Swaps reverse claim fee errors', () => {
    beforeEach(() => {
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => jest.restoreAllMocks());

    const errorsShown = () =>
        byType('ErrorMessage').map((e: any) => e.props.message);

    it('does not ask for a rate while the mempool rate is on its way', async () => {
        await renderView(new Promise(() => {}));

        expect(errorsShown()).not.toContain(
            'views.Swaps.reverseClaimFeeRateRequired'
        );
    });

    it('asks for a rate once the mempool lookup fails', async () => {
        const offline = Promise.reject(new Error('offline'));
        // handled by the screen once it asks; not an unhandled rejection
        offline.catch(() => {});
        await renderView(offline);

        expect(errorsShown()).toContain(
            'views.Swaps.reverseClaimFeeRateRequired'
        );
    });

    it('asks for a rate when the user enters an unusable one', async () => {
        await renderView(new Promise(() => {}));

        await setFeeRate('0');

        expect(errorsShown()).toContain(
            'views.Swaps.reverseClaimFeeRateRequired'
        );
    });

    it('says why Initiate is disabled when the claim quote is above the maximum', async () => {
        // more than 2000 sat/vB on the largest claim
        await renderView(mempool(5), 2000 * 152 + 1);
        await enterAddress();
        await enter(sendInput(), '1000000');

        expect(initiate().props.disabled).toBe(true);
        expect(errorsShown()).toEqual([
            'views.Swaps.invalidReverseSwapResponse'
        ]);
    });

    it('shows no error for a usable rate and quote', async () => {
        await renderView(mempool(5));

        expect(errorsShown()).toEqual([]);
    });
});

const SCANNED = 'bc1qscannedfromqrcode';
const TYPED = 'bc1qtypedbytheuser';

// what SwapsQRScanner puts in the route params after a bitcoin: scan
const scanOf = (value: string, satAmount?: string) => ({
    initialInvoice: value,
    initialAmountSats: satAmount,
    initialReverse: true,
    initialFee: undefined
});

// AmountInput tells the form, then the keypad screen blurs it
const openKeypad = (field: any) =>
    act(async () => {
        field.props.onNavigateAway?.();
        listeners.blur();
    });

const leave = () => act(async () => listeners.blur());

const scan = (value: string) =>
    act(async () =>
        screen.rerender(
            <Swaps {...viewProps} route={{ params: scanOf(value) }} />
        )
    );

describe('Swaps address after a QR scan', () => {
    beforeEach(() => {
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });
    afterEach(() => jest.restoreAllMocks());

    it.each([
        ['send', sendInput],
        ['receive', receiveInput]
    ])(
        'keeps the typed address while the %s amount is entered',
        async (_, field) => {
            await renderView(mempool(1), 300, scanOf(SCANNED));
            expect(address()).toBe(SCANNED);

            await enterAddress(TYPED);
            await openKeypad(field());

            expect(address()).toBe(TYPED);
        }
    );

    // a bitcoin:...?amount= scan fills the amounts in a setState callback
    it.each([
        ['send', sendInput],
        ['receive', receiveInput]
    ])(
        'keeps the typed address and the scanned amount while the %s amount is entered',
        async (_, field) => {
            await renderView(mempool(1), 300, scanOf(SCANNED, '50000'));
            expect(address()).toBe(SCANNED);
            expect(receiveInput().props.amount).toBe('50000');

            await enterAddress(TYPED);
            await openKeypad(field());

            expect(address()).toBe(TYPED);
            expect(receiveInput().props.amount).toBe('50000');
        }
    );

    it.each([
        ['without', undefined],
        ['with', '50000']
    ])(
        'does not refill the form %s an amount when it is reset',
        async (_, satAmount) => {
            await renderView(mempool(1), 300, scanOf(SCANNED, satAmount));

            await enterAddress(TYPED);
            await leave();

            expect(address()).toBe('');
            expect(receiveInput().props.amount).toBe('');
        }
    );

    it('applies a new scan after the form was reset', async () => {
        await renderView(mempool(1), 300, scanOf(SCANNED));

        await leave();
        await scan(TYPED);

        expect(address()).toBe(TYPED);
    });

    it('shows the unreadable amount warning and clears it on edit, valid scan, or reset', async () => {
        const warningMessages = () =>
            byType('WarningMessage').map((n: any) => n.props.message);

        await renderView(mempool(1), 300, scanOf(SCANNED, '50000'));
        expect(receiveInput().props.amount).toBe('50000');
        expect(warningMessages()).toEqual([]);

        // Scanning a QR with an unreadable amount shows the warning and clears
        // the previously scanned amount
        await act(async () =>
            screen.rerender(
                <Swaps
                    {...viewProps}
                    route={{
                        params: {
                            initialInvoice: SCANNED,
                            initialAmountSats: undefined,
                            initialReverse: true,
                            amountUnreadable: true
                        }
                    }}
                />
            )
        );
        expect(warningMessages()).toEqual(['general.qrAmountUnreadable']);
        expect(receiveInput().props.amount).toBe('');

        // Manually editing the address clears the warning
        await enterAddress(TYPED);
        expect(warningMessages()).toEqual([]);

        // Scanning another unreadable QR brings it back, and leaving resets it
        await act(async () =>
            screen.rerender(
                <Swaps
                    {...viewProps}
                    route={{
                        params: {
                            initialInvoice: SCANNED,
                            initialAmountSats: undefined,
                            initialReverse: true,
                            amountUnreadable: true
                        }
                    }}
                />
            )
        );
        expect(warningMessages()).toEqual(['general.qrAmountUnreadable']);

        await leave();
        expect(warningMessages()).toEqual([]);
    });
});

// what the Send shortcut puts in the route params
const sendShortcut = (satAmount: string, fee?: string) => ({
    initialInvoice: SCANNED,
    initialAmountSats: satAmount,
    initialReverse: true,
    initialFee: fee
});

describe('Swaps reverse swap prefilled with an amount', () => {
    beforeEach(() => {
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => jest.restoreAllMocks());

    const mempoolLookups = () =>
        viewProps.FeeStore.getOnchainFeesviaMempool.mock.calls.length;

    const startSwap = () => act(async () => initiate().props.onPress());

    // (50000 + 400 + 300) / 0.995, rounded up. With the submarine formula
    // it would be 50000 + 250 + 700 = 50950, and the address would
    // receive less than asked.
    it.each([
        ['a mempool rate that keeps the claim quote', () => mempool(1)],
        [
            'a failed mempool lookup',
            () => {
                const offline = Promise.reject(new Error('offline'));
                offline.catch(() => {});
                return offline;
            }
        ]
    ])('works out the send amount as a reverse swap with %s', async (_, m) => {
        await renderView(m(), 300, sendShortcut('50000'));

        expect(receiveInput().props.amount).toBe('50000');
        expect(sendInput().props.amount).toBe('50955');
    });

    it('claims at the fee rate entered in Send', async () => {
        const store = await renderView(
            mempool(1),
            300,
            sendShortcut('50000', '25')
        );

        // (50000 + 400 + 25 x 152) / 0.995, rounded up
        expect(sendInput().props.amount).toBe('54473');
        expect(mempoolLookups()).toBe(0);

        await startSwap();
        expect(store.createReverseSwap).toHaveBeenCalledWith(
            SCANNED,
            54473,
            '25',
            expect.anything()
        );
    });

    it('looks up a mempool rate when Send had no usable rate', async () => {
        await renderView(mempool(25), 300, sendShortcut('50000', '0'));

        expect(mempoolLookups()).toBe(1);
        expect(sendInput().props.amount).toBe('54473');
    });

    it('keeps a user-edited claim fee after scanning a QR with an amount', async () => {
        const initialParams = sendShortcut('50000', '25');
        const store = await renderView(mempool(1), 300, initialParams);

        await setFeeRate('5');

        // SwapsQRScanner navigates back with merge: true and initialFee: undefined
        const mergedParams = {
            ...initialParams,
            ...scanOf(TYPED, '60000')
        };
        await act(async () =>
            screen.rerender(
                <Swaps {...viewProps} route={{ params: mergedParams }} />
            )
        );

        // (60000 + 400 + 5 x 152) / 0.995, rounded up
        expect(sendInput().props.amount).toBe('61468');
        await startSwap();
        expect(store.createReverseSwap).toHaveBeenCalledWith(
            TYPED,
            61468,
            '5',
            expect.anything()
        );
    });

    it('shows reverseClaimFeeRateRequired when clearing Send claim fee', async () => {
        await renderView(mempool(1), 300, sendShortcut('50000', '25'));

        await setFeeRate('');

        expect(initiate().props.disabled).toBe(true);
        expect(
            byType('ErrorMessage').map((e: any) => e.props.message)
        ).toContain('views.Swaps.reverseClaimFeeRateRequired');
    });
});
