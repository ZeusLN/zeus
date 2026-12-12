jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../../stores/Stores', () => ({
    unitsStore: { units: 'sats' },
    settingsStore: {
        settings: {
            fiat: 'USD',
            display: {
                showAllDecimalPlaces: false,
                removeDecimalSpaces: false
            }
        }
    },
    fiatStore: {
        fiatRates: [{ code: 'USD', rate: 50000 }],
        getSymbol: () => ({
            symbol: '$',
            space: false,
            rtl: false,
            separatorSwap: false,
            decimalPlaces: 2
        }),
        symbolLookup: () => ({ decimalPlaces: 2 })
    }
}));
jest.mock('../../utils/LocaleUtils');
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));
jest.mock('../../utils/LnurlPayUtils', () => ({
    verifyLnurlPayInvoice: jest.fn(),
    isLnurlCallbackAllowed: jest.fn(() => ({ ok: true })),
    getLnurlHost: jest.requireActual('../../utils/LnurlPayUtils').getLnurlHost
}));
// the callback request never settles, so Confirm only shows what it sent
const mockFetchLnurlUrl = jest.fn((..._args: any[]) => new Promise(() => {}));
jest.mock('react-native-blob-util', () => ({}));
jest.mock('../../utils/LnurlFetchUtils', () => ({
    fetchLnurlUrl: (...args: any[]) => mockFetchLnurlUrl(...args)
}));
jest.mock('react-native-gesture-handler', () => ({ ScrollView: 'ScrollView' }));
jest.mock('../../components/Amount', () => 'Amount');
jest.mock('../../components/AmountInput', () => 'AmountInput');
jest.mock('../../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress, disabled }: any) => (
        <Pressable role="button" onPress={onPress} disabled={disabled}>
            <Text>{title}</Text>
        </Pressable>
    );
});
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../components/TextInput', () => 'TextInput');
jest.mock('../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../components/layout/Row', () => ({ Row: 'Row' }));
jest.mock('./Metadata', () => 'LnurlPayMetadata');
jest.mock('../../models/Contact', () => class Contact {});

import * as React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import LnurlPay from './LnurlPay';
import { unitsStore } from '../../stores/Stores';
import { verifyLnurlPayInvoice } from '../../utils/LnurlPayUtils';

const FIXED_SATS = 12618;
const CONFIRM = 'views.LnurlPay.LnurlPay.confirm';

const lnurlParams = (minSats: number, maxSats: number) => ({
    domain: 'example.com',
    callback: 'https://example.com/callback',
    minSendable: minSats * 1000,
    maxSendable: maxSats * 1000,
    metadata: JSON.stringify([['text/plain', 'test']]),
    commentAllowed: 0
});

const renderView = async (params: { [key: string]: any }) => {
    const listeners: { [event: string]: () => void } = {};
    const props = {
        navigation: {
            addListener: jest.fn((event: string, listener: () => void) => {
                listeners[event] = listener;
            }),
            removeListener: jest.fn(),
            navigate: jest.fn(),
            goBack: jest.fn()
        },
        route: { params },
        // resetUnits() is a no-op here, so the screen has to get the unit
        // right on its own
        UnitsStore: { resetUnits: jest.fn() },
        ContactStore: { contacts: [] },
        CashuStore: {},
        InvoicesStore: {},
        LnurlPayStore: {}
    };
    await render(<LnurlPay {...(props as any)} />);
    return { ...props, listeners };
};

const hostOfType = (type: string) =>
    screen.container.queryAll((n) => n.type === type)[0];

const amountInputProps = () => {
    const input = hostOfType('AmountInput');
    expect(input).toBeDefined();
    return input.props;
};

// Presses Confirm and returns the msat amount sent to the callback
const confirmedMsat = async () => {
    mockFetchLnurlUrl.mockClear();
    await fireEvent.press(screen.getByRole('button', { name: CONFIRM }));
    const [url] = mockFetchLnurlUrl.mock.calls[0];
    return new URL(url).searchParams.get('amount');
};

describe('LnurlPay fixed-amount prefill', () => {
    afterEach(() => {
        unitsStore.units = 'sats';
    });

    it('prefills a fixed request in sats while units are fiat', async () => {
        unitsStore.units = 'fiat';
        await renderView({ lnurlParams: lnurlParams(FIXED_SATS, FIXED_SATS) });

        expect(amountInputProps()).toMatchObject({
            amount: '12618',
            forceUnit: 'sats'
        });
        expect(await confirmedMsat()).toBe('12618000');
    });

    it('prefills a fixed request in sats while units are BTC', async () => {
        unitsStore.units = 'BTC';
        await renderView({ lnurlParams: lnurlParams(FIXED_SATS, FIXED_SATS) });

        expect(amountInputProps()).toMatchObject({
            amount: '12618',
            forceUnit: 'sats'
        });
        expect(await confirmedMsat()).toBe('12618000');
    });

    it('ignores a satAmount param on a fixed request', async () => {
        unitsStore.units = 'fiat';
        // Send forwards its own amount as a string (validateAddress in Send.tsx)
        await renderView({
            lnurlParams: lnurlParams(FIXED_SATS, FIXED_SATS),
            satAmount: '5000'
        });

        expect(amountInputProps()).toMatchObject({
            amount: '12618',
            forceUnit: 'sats',
            locked: true
        });
        expect(await confirmedMsat()).toBe('12618000');
    });

    it('ignores an amount param on a fixed request', async () => {
        unitsStore.units = 'fiat';
        await renderView({
            lnurlParams: lnurlParams(FIXED_SATS, FIXED_SATS),
            amount: '2.50'
        });

        expect(amountInputProps()).toMatchObject({
            amount: '12618',
            forceUnit: 'sats',
            locked: true
        });
        expect(await confirmedMsat()).toBe('12618000');
    });

    it('keeps the fixed amount when the screen regains focus after a switch to fiat', async () => {
        const { listeners } = await renderView({
            lnurlParams: lnurlParams(FIXED_SATS, FIXED_SATS)
        });
        expect(listeners.focus).toBeDefined();

        unitsStore.units = 'fiat';
        await act(async () => listeners.focus());

        expect(amountInputProps()).toMatchObject({
            amount: '12618',
            forceUnit: 'sats'
        });
        expect(await confirmedMsat()).toBe('12618000');
    });

    it('starts a variable request empty, with Confirm disabled', async () => {
        unitsStore.units = 'fiat';
        await renderView({ lnurlParams: lnurlParams(1, 100000) });

        expect(amountInputProps().amount).toBe('');
        expect(amountInputProps().forceUnit).toBeUndefined();
        expect(screen.getByRole('button', { name: CONFIRM })).toBeDisabled();
    });

    it('still prefills a variable request from a satAmount param in the current unit', async () => {
        unitsStore.units = 'fiat';
        await renderView({
            lnurlParams: lnurlParams(1, 100000),
            satAmount: '5000'
        });

        expect(amountInputProps().amount).toBe('2.50');
        expect(amountInputProps().forceUnit).toBeUndefined();
        expect(await confirmedMsat()).toBe('5000000');
    });

    it('prefills a variable request from an amount param', async () => {
        unitsStore.units = 'fiat';
        await renderView({
            lnurlParams: lnurlParams(1, 100000),
            amount: '2.50'
        });

        expect(amountInputProps()).toMatchObject({
            amount: '2.50',
            forceUnit: undefined,
            locked: false
        });
        expect(await confirmedMsat()).toBe('5000000');
    });

    it('sends the sat amount entered in the input, not the display amount', async () => {
        unitsStore.units = 'fiat';
        await renderView({ lnurlParams: lnurlParams(1, 100000) });

        await fireEvent(
            hostOfType('AmountInput'),
            'amountChange',
            '2.50',
            5000
        );

        expect(await confirmedMsat()).toBe('5000000');
    });
});

describe('LnurlPay fixed and variable requests', () => {
    it('resets units only for a fixed request', async () => {
        const fixed = await renderView({
            lnurlParams: lnurlParams(FIXED_SATS, FIXED_SATS)
        });
        expect(fixed.UnitsStore.resetUnits).toHaveBeenCalledTimes(1);

        const variable = await renderView({
            lnurlParams: lnurlParams(1, 100000)
        });
        expect(variable.UnitsStore.resetUnits).not.toHaveBeenCalled();
    });

    it('shows the min-max range only for a variable request', async () => {
        await renderView({ lnurlParams: lnurlParams(FIXED_SATS, FIXED_SATS) });
        expect(hostOfType('Amount')).toBeUndefined();

        await renderView({ lnurlParams: lnurlParams(1, 100000) });
        expect(hostOfType('Amount').props.sats).toBe(1);
    });

    it('labels only a fixed request as a fixed amount', async () => {
        await renderView({ lnurlParams: lnurlParams(FIXED_SATS, FIXED_SATS) });
        expect(
            screen.getByText('(views.ClinkPay.fixedAmount)', { exact: false })
        ).toBeOnTheScreen();

        await renderView({ lnurlParams: lnurlParams(1, 100000) });
        expect(
            screen.queryByText('views.ClinkPay.fixedAmount', { exact: false })
        ).not.toBeOnTheScreen();
    });
});

describe('LnurlPay comment', () => {
    it('limits the comment input to commentAllowed characters', async () => {
        await renderView({
            lnurlParams: { ...lnurlParams(1, 100000), commentAllowed: 600 }
        });
        expect(hostOfType('TextInput').props.maxLength).toBe(600);
    });

    it('shows no comment input when commentAllowed is 0', async () => {
        await renderView({ lnurlParams: lnurlParams(1, 100000) });
        expect(hostOfType('TextInput')).toBeUndefined();
    });

    // LUD-12 makes commentAllowed a number, but the Lightning address paths
    // pass the server's JSON unchanged. A string maxLength crashed Android.
    it.each([
        ['a string', '255'],
        ['a fraction', 255.7],
        ['negative', -1],
        ['missing', undefined]
    ])(
        'shows no comment input when commentAllowed is %s',
        async (_label, commentAllowed) => {
            await renderView({
                lnurlParams: { ...lnurlParams(1, 100000), commentAllowed }
            });
            expect(hostOfType('TextInput')).toBeUndefined();
            expect(
                screen.queryByText('views.LnurlPay.LnurlPay.commentWithLimit')
            ).toBeNull();
        }
    );
});

describe('LnurlPay domain', () => {
    // js-lnurl's getDomain reads shop.example out of these callbacks
    it.each([
        'https://other.example\\@shop.example/callback',
        'https://other.example#@shop.example/callback'
    ])('names the host %s is sent to', async (callback) => {
        await renderView({
            lnurlParams: {
                ...lnurlParams(1, 100000),
                domain: 'shop.example',
                callback
            }
        });

        expect(screen.getByText('other.example')).toBeOnTheScreen();
        expect(screen.queryByText('shop.example')).toBeNull();
    });

    it('names the callback host, not a domain sent by the server', async () => {
        const alertSpy = jest
            .spyOn(Alert, 'alert')
            .mockImplementation(() => {});
        mockFetchLnurlUrl.mockResolvedValueOnce({
            json: () => ({ status: 'ERROR', reason: 'nope' })
        });
        await renderView({
            lnurlParams: {
                ...lnurlParams(FIXED_SATS, FIXED_SATS),
                domain: 'shop.example'
            },
            lightningAddress: 'tips@example.com'
        });

        await fireEvent.press(screen.getByRole('button', { name: CONFIRM }));
        await act(async () => {
            await new Promise(setImmediate);
        });

        expect(alertSpy).toHaveBeenCalledWith(
            '[error] example.com says:',
            'nope',
            expect.any(Array),
            { cancelable: false }
        );
        alertSpy.mockRestore();
    });
});

describe('LnurlPay with invalid lnurlParams', () => {
    let alertSpy: jest.SpyInstance;

    beforeEach(() => {
        alertSpy = jest
            .spyOn(Alert, 'alert')
            .mockImplementation(() => undefined);
    });

    // Restored here, not in the test, so a failing assertion can't leak it
    afterEach(() => {
        alertSpy.mockRestore();
    });

    // The alert carries our message, not a TypeError, and the amount input
    // is never rendered
    const expectRejected = () => {
        expect(alertSpy).toHaveBeenCalledWith(
            'views.LnurlPay.LnurlPay.invalidParams',
            'views.LnurlPay.LnurlPay.errorInvalidRequest',
            expect.any(Array),
            { cancelable: false }
        );
        expect(hostOfType('AmountInput')).toBeUndefined();
    };

    it('rejects missing lnurlParams and keeps the units', async () => {
        const { UnitsStore } = await renderView({});

        expectRejected();
        expect(UnitsStore.resetUnits).not.toHaveBeenCalled();
    });

    it('rejects a request with only a callback', async () => {
        await renderView({
            lnurlParams: {
                callback: 'https://example.com/callback',
                tag: 'payRequest'
            }
        });
        expectRejected();
    });

    it('rejects a request whose minSendable is above maxSendable', async () => {
        await renderView({ lnurlParams: lnurlParams(2000, 1000) });
        expectRejected();
    });

    it.each([
        ['a request without a callback', { callback: undefined }],
        ['a string minSendable', { minSendable: '1000' }],
        ['a NaN maxSendable', { maxSendable: NaN }],
        ['an Infinity maxSendable', { maxSendable: Infinity }],
        ['a fixed request for 0 msat', { minSendable: 0, maxSendable: 0 }],
        ['a variable request with minSendable 0', { minSendable: 0 }],
        ['a negative minSendable', { minSendable: -1000 }],
        ['a minSendable of 0.5 msat', { minSendable: 0.5 }]
    ])('rejects %s', async (_name, change) => {
        await renderView({
            lnurlParams: { ...lnurlParams(1, 100000), ...change }
        });
        expectRejected();
    });

    it.each([
        ['a fixed request for 1 msat', { minSendable: 1, maxSendable: 1 }],
        ['a variable request with minSendable 1', { minSendable: 1 }]
    ])('accepts %s', async (_name, change) => {
        await renderView({
            lnurlParams: { ...lnurlParams(1, 100000), ...change }
        });

        expect(alertSpy).not.toHaveBeenCalled();
        expect(hostOfType('AmountInput')).toBeDefined();
    });

    it('renders only the header, with a way back', async () => {
        await renderView({});

        expect(hostOfType('Header').props.leftComponent).toBe('Back');
        expect(hostOfType('AmountInput')).toBeUndefined();
    });

    it('goes back when the alert is dismissed', async () => {
        const { navigation } = await renderView({});
        const [, , buttons] = alertSpy.mock.calls[0];

        buttons[0].onPress();

        expect(navigation.goBack).toHaveBeenCalledTimes(1);
    });
});

describe('LnurlPay ecash payment', () => {
    // BOLT 11 spec vectors with different payment hashes
    const SERVICE_INVOICE =
        'lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdpquwpc4curk03c9wlrswe78q4eyqc7d8d0xqzpu9qrsgqhtjpauu9ur7fw2thcl4y9vfvh4m9wlfyz2gem29g5ghe2aak2pm3ps8fdhtceqsaagty2vph7utlgj48u0ged6a337aewvraedendscp573dxr';
    const OTHER_INVOICE =
        'lnbcrt1230n1pj429x7pp57t97q4awqj3f529snr0pa6senk83sq5pp760qf5a4jzvd7xgwcksdqqcqzzsxqrrsssp57eqtv7vxr46arupna3w4ct0lkf2mqmz9wt044cwkks0rwlnhfr5s9qyyssqragwpwav7nfwv2xyuuamxxj4pnnpzv2hlw7j473repd3sq7st698ta9kmzmygt0w7tmncl56a6mnma0w7e5dlpqd0wy6x3v35rssldspjhh8p0';
    const SERVICE_PAYMENT_HASH =
        '0001020304050607080900010203040506070809000102030405060708090102';

    beforeEach(() => {
        jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        (verifyLnurlPayInvoice as jest.Mock).mockReturnValue({ ok: true });
        mockFetchLnurlUrl.mockReset();
        mockFetchLnurlUrl.mockResolvedValue({
            json: () => ({ pr: SERVICE_INVOICE })
        });
    });

    afterEach(() => {
        jest.restoreAllMocks();
        mockFetchLnurlUrl.mockReset();
        mockFetchLnurlUrl.mockImplementation(() => new Promise(() => {}));
    });

    const planFor = (overrides: any = {}) => ({
        paymentRequest: SERVICE_INVOICE,
        payReq: { payment_hash: SERVICE_PAYMENT_HASH },
        meltQuotes: [],
        mintBalance: 300,
        amount: 250,
        ...overrides
    });

    // Confirms an ecash payment whose quote resolves with plan. With
    // storeDecoys, another caller loads OTHER_INVOICE into the shared
    // CashuStore during the mint quote round trip, in the fields the store
    // had before plans
    const confirmEcash = async (
        plan: any = planFor(),
        { storeDecoys = false } = {}
    ) => {
        const CashuStore: any = {};
        CashuStore.getPayReq = jest.fn(async () => {
            if (storeDecoys) {
                CashuStore.paymentRequest = OTHER_INVOICE;
                CashuStore.payReq = { payment_hash: 'other-payment-hash' };
                CashuStore.getPayReqError = 'error of the other invoice';
            }
            return plan;
        });
        const navigation = {
            addListener: jest.fn(),
            removeListener: jest.fn(),
            navigate: jest.fn(),
            goBack: jest.fn()
        };
        const LnurlPayStore = { keep: jest.fn() };
        const InvoicesStore = { getPayReq: jest.fn(async () => {}) };
        await render(
            <LnurlPay
                {...({
                    navigation,
                    route: {
                        params: {
                            lnurlParams: lnurlParams(250000, 250000),
                            ecash: true
                        }
                    },
                    UnitsStore: { resetUnits: jest.fn() },
                    ContactStore: { contacts: [] },
                    CashuStore,
                    InvoicesStore,
                    LnurlPayStore
                } as any)}
            />
        );
        await fireEvent.press(screen.getByRole('button', { name: CONFIRM }));
        await act(async () => {
            await new Promise(setImmediate);
        });
        return { navigation, LnurlPayStore, InvoicesStore, CashuStore };
    };

    it('passes the invoice it checked to ChoosePaymentMethod', async () => {
        const { navigation, CashuStore } = await confirmEcash();

        expect(CashuStore.getPayReq).toHaveBeenCalledWith(SERVICE_INVOICE);
        expect(Alert.alert).not.toHaveBeenCalled();
        expect(navigation.navigate).toHaveBeenCalledTimes(1);
        expect(navigation.navigate).toHaveBeenCalledWith(
            'ChoosePaymentMethod',
            { lightning: SERVICE_INVOICE, locked: true }
        );
    });

    it('records the payment under the checked invoice payment hash', async () => {
        const { LnurlPayStore } = await confirmEcash();

        expect(LnurlPayStore.keep).toHaveBeenCalledTimes(1);
        expect(LnurlPayStore.keep.mock.calls[0][0]).toBe(SERVICE_PAYMENT_HASH);
    });

    it('shows the error of its own plan and stays on the screen', async () => {
        const { navigation, LnurlPayStore } = await confirmEcash(
            planFor({ error: 'mint is offline' })
        );

        expect(Alert.alert).toHaveBeenCalledTimes(1);
        expect(Alert.alert).toHaveBeenCalledWith(
            'views.LnurlPay.LnurlPay.invalidInvoice',
            'mint is offline',
            expect.any(Array),
            expect.any(Object)
        );
        expect(LnurlPayStore.keep).not.toHaveBeenCalled();
        expect(navigation.navigate).not.toHaveBeenCalled();
        expect(hostOfType('LoadingIndicator')).toBeUndefined();
    });

    // ChoosePaymentMethod offers the other payment methods
    it('carries on to ChoosePaymentMethod when its plan is short of ecash', async () => {
        const { navigation, LnurlPayStore } = await confirmEcash(
            planFor({ error: 'Stores.CashuStore.notEnoughFunds: 250 sats' })
        );

        expect(Alert.alert).not.toHaveBeenCalled();
        expect(LnurlPayStore.keep).toHaveBeenCalledTimes(1);
        expect(navigation.navigate).toHaveBeenCalledWith(
            'ChoosePaymentMethod',
            { lightning: SERVICE_INVOICE, locked: true }
        );
    });

    it('ignores the error and invoice another caller left on CashuStore', async () => {
        const { navigation, LnurlPayStore } = await confirmEcash(planFor(), {
            storeDecoys: true
        });

        expect(Alert.alert).not.toHaveBeenCalled();
        expect(LnurlPayStore.keep.mock.calls[0][0]).toBe(SERVICE_PAYMENT_HASH);
        expect(navigation.navigate).toHaveBeenCalledWith(
            'ChoosePaymentMethod',
            { lightning: SERVICE_INVOICE, locked: true }
        );
    });

    // ChoosePaymentMethod decodes the invoice for its own Lightning fee row
    it('leaves the Lightning decode to ChoosePaymentMethod', async () => {
        const { InvoicesStore } = await confirmEcash();

        expect(InvoicesStore.getPayReq).not.toHaveBeenCalled();
    });
});

describe('LnurlPay invoice decode', () => {
    const PR = 'lnbc-from-lnurl';

    beforeEach(() => {
        unitsStore.units = 'sats';
        (verifyLnurlPayInvoice as jest.Mock).mockReturnValue({ ok: true });
        mockFetchLnurlUrl.mockResolvedValueOnce({
            json: () => ({ pr: PR, successAction: { tag: 'noop' } })
        });
    });

    afterEach(() => {
        mockFetchLnurlUrl.mockImplementation(() => new Promise(() => {}));
        jest.restoreAllMocks();
    });

    // getPayReq is the store's decode: it resolves with the invoice or
    // rejects, and keeps nothing
    const confirm = async (getPayReq: jest.Mock) => {
        const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        const LnurlPayStore = { keep: jest.fn() };
        const navigate = jest.fn();
        await render(
            <LnurlPay
                {...({
                    navigation: {
                        addListener: jest.fn(),
                        removeListener: jest.fn(),
                        navigate,
                        goBack: jest.fn()
                    },
                    route: { params: { lnurlParams: lnurlParams(1, 1000) } },
                    UnitsStore: { resetUnits: jest.fn() },
                    ContactStore: { contacts: [] },
                    CashuStore: {},
                    InvoicesStore: { getPayReq },
                    LnurlPayStore
                } as any)}
            />
        );
        await fireEvent(hostOfType('AmountInput'), 'amountChange', '10', 10);
        await fireEvent.press(screen.getByRole('button', { name: CONFIRM }));
        await act(async () => {
            await new Promise((resolve) => setImmediate(resolve));
        });
        expect(getPayReq).toHaveBeenCalledWith(PR);
        return { alert, keep: LnurlPayStore.keep, navigate };
    };

    it('binds the LNURL to the invoice it decoded and opens PaymentRequest with it', async () => {
        const { alert, keep, navigate } = await confirm(
            jest.fn(async () => ({
                payment_hash: 'aa',
                description_hash: 'dd'
            }))
        );

        expect(keep).toHaveBeenCalledWith(
            'aa',
            'example.com',
            undefined,
            expect.any(String),
            'dd',
            { tag: 'noop' },
            ''
        );
        expect(navigate).toHaveBeenCalledTimes(1);
        expect(navigate).toHaveBeenCalledWith('PaymentRequest', {
            paymentRequest: PR
        });
        expect(alert).not.toHaveBeenCalled();
        expect(hostOfType('LoadingIndicator')).toBeUndefined();
    });

    it('binds empty hashes when the decode has none', async () => {
        const { keep, navigate } = await confirm(jest.fn(async () => ({})));

        expect(keep.mock.calls[0][0]).toBe('');
        expect(keep.mock.calls[0][4]).toBe('');
        expect(navigate).toHaveBeenCalledWith('PaymentRequest', {
            paymentRequest: PR
        });
    });

    // A deep link or NFC tap used to replace the decode in InvoicesStore and
    // stop this flow. Each caller now gets its own answer
    it('carries on with its own invoice when another one is decoded meanwhile', async () => {
        const getPayReq: jest.Mock = jest.fn(async (request: string) => {
            if (request === PR) await getPayReq('lnbc-deep-link');
            return request === PR
                ? { payment_hash: 'aa', description_hash: 'dd' }
                : { payment_hash: 'bb', description_hash: 'ee' };
        });
        const { keep, navigate } = await confirm(getPayReq);

        expect(keep).toHaveBeenCalledTimes(1);
        expect(keep.mock.calls[0][0]).toBe('aa');
        expect(keep.mock.calls[0][4]).toBe('dd');
        expect(navigate).toHaveBeenCalledWith('PaymentRequest', {
            paymentRequest: PR
        });
    });

    it('shows the error of a failed decode and stays on the screen', async () => {
        const { alert, keep, navigate } = await confirm(
            jest.fn(async () => {
                throw new Error('decode failed');
            })
        );

        expect(alert).toHaveBeenCalledTimes(1);
        expect(alert).toHaveBeenCalledWith(
            'views.LnurlPay.LnurlPay.invalidInvoice',
            'decode failed',
            expect.any(Array),
            expect.any(Object)
        );
        expect(keep).not.toHaveBeenCalled();
        expect(navigate).not.toHaveBeenCalled();
        expect(hostOfType('LoadingIndicator')).toBeUndefined();
    });
});
