jest.mock('react-native-blob-util', () => ({}));
jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => ({
    ButtonGroup: 'ButtonGroup',
    Icon: 'Icon'
}));
jest.mock('react-native-nfc-manager', () => ({ isSupported: jest.fn() }));
jest.mock('../utils/handleAnything', () => jest.fn());
jest.mock('../utils/BackendUtils', () => {
    const mocked: any = {
        supportsOnchainReceiving: () => true,
        supportsAddressTypeSelection: () => false,
        watchInvoicePaid: jest.fn(() => jest.fn()),
        watchOnchainReceived: jest.fn(() => jest.fn())
    };
    // render() asks for many supports*() flags; unlisted ones are off
    return new Proxy(mocked, {
        get: (target, key) =>
            key in target
                ? target[key]
                : key === '__esModule'
                ? false
                : () => false
    });
});
jest.mock('../stores/SettingsStore', () => ({
    TIME_PERIOD_KEYS: [],
    DefaultInvoiceType: { Unified: 'unified', Lightning: 'lightning' }
}));
jest.mock('../utils/LocaleUtils', () => ({
    localeString: (key: string, params?: { domain?: string }) =>
        params?.domain ? `${key} ${params.domain}` : key
}));
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));
jest.mock('../utils/LndUtils', () => ({
    toWalletrpcAddressTypeName: jest.fn()
}));
jest.mock('../utils/NFCUtils', () => ({
    isNfcWithdraw: jest.requireActual('../utils/NFCUtils').isNfcWithdraw,
    scanNfcTag: jest.fn()
}));
jest.mock('../utils/UnitsUtils', () => ({
    SATS_PER_BTC: 100000000,
    numberWithCommas: (x: string | number) => `${x}`
}));
jest.mock('../utils/AmountUtils', () => ({ getAmountFromSats: jest.fn() }));
jest.mock('../utils/ExpiryUtils', () => ({
    ExpirationPreset: {},
    TimePeriod: {},
    expirationIndexFromSeconds: jest.fn(),
    expirySecondsFromInput: jest.fn(),
    localizedExpiryDuration: jest.fn()
}));
jest.mock('../components/Amount', () => 'Amount');
jest.mock('../components/AmountInput', () => ({
    __esModule: true,
    default: 'AmountInput',
    getSatAmount: jest.fn()
}));
jest.mock('../components/Button', () => 'Button');
jest.mock('../components/CollapsedQR', () => 'CollapsedQR');
jest.mock('../components/DropdownSetting', () => 'DropdownSetting');
jest.mock('../components/Header', () => 'Header');
jest.mock('../components/HopPicker', () => 'HopPicker');
jest.mock('../components/KeyValue', () => 'KeyValue');
jest.mock('../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../components/PaidIndicator', () => 'PaidIndicator');
jest.mock('../components/ModalBox', () => 'ModalBox');
jest.mock('../components/layout/Row', () => ({ Row: 'Row' }));
jest.mock('../components/Screen', () => 'Screen');
jest.mock('../components/SuccessAnimation', () => 'SuccessAnimation');
jest.mock('../components/SuccessErrorMessage', () => ({
    SuccessMessage: 'SuccessMessage',
    WarningMessage: 'WarningMessage',
    ErrorMessage: 'ErrorMessage'
}));
jest.mock('../components/Switch', () => 'Switch');
jest.mock('../components/Text', () => 'Text');
jest.mock('../components/TextInput', () => 'TextInput');
jest.mock('../components/layout/Spacer', () => ({ Spacer: 'Spacer' }));
jest.mock('../components/Accordion', () => 'Accordion');
jest.mock(
    '../components/AnimatedGradientBorder',
    () => 'AnimatedGradientBorder'
);
jest.mock('../components/SVG/UnifiedSvg', () => 'UnifiedSvg');
jest.mock('../components/SVG/LightningSvg', () => 'LightningSvg');
jest.mock('../components/SVG/OnChainSvg', () => 'OnChainSvg');
jest.mock('../components/SVG/AddressSvg', () => 'AddressSvg');
jest.mock('../assets/images/SVG/wordmark-black.svg', () => 'Wordmark');
jest.mock('../assets/images/SVG/Caret Down.svg', () => 'CaretDown');
jest.mock('../assets/images/SVG/Caret Right.svg', () => 'CaretRight');
jest.mock('../assets/images/SVG/Lock.svg', () => 'LockIcon');
jest.mock('../assets/images/SVG/Gear.svg', () => 'Gear');
jest.mock('../assets/images/SVG/NFC-alt.svg', () => 'NfcIcon');
jest.mock('../stores/Stores', () => ({}));
jest.mock('../stores/LSPStore', () => ({}));
jest.mock('../stores/ChannelsStore', () => ({}));
jest.mock('../stores/NodeInfoStore', () => ({}));
jest.mock('../ldknode/LdkNodeInjection', () => ({}));
jest.mock('react-native-blob-util', () => ({ fetch: jest.fn() }));

import * as React from 'react';
import { Alert, TouchableOpacity } from 'react-native';
import Receive from './Receive';
import BackendUtils from '../utils/BackendUtils';
import handleAnything from '../utils/handleAnything';
import { scanNfcTag } from '../utils/NFCUtils';
import { getSatAmount } from '../components/AmountInput';
import InvoicesStore from '../stores/InvoicesStore';

// value is in the display unit (here fiat), satAmount in sats, as set by
// AmountInput's onAmountChange
const makeView = (state: { value: string; satAmount: string | number }) => {
    const view = new Receive({
        navigation: { navigate: jest.fn() },
        route: { params: {} },
        SettingsStore: { settings: {} },
        NodeInfoStore: { nodeInfo: { block_height: 900000 } }
    } as unknown as React.ComponentProps<typeof Receive>);
    view.state = { ...view.state, ...state };
    return view;
};

describe('Receive.subscribeInvoice', () => {
    beforeEach(() => jest.clearAllMocks());

    it('watches on-chain for the sat amount, not the fiat display amount', () => {
        // 10,000 KRW is roughly 7,100 sats: a 7,100 sat output must
        // satisfy the watcher
        const view = makeView({ value: '10000', satAmount: '7100' });

        view.subscribeInvoice('rhash', 'bc1qwatched');

        expect(BackendUtils.watchOnchainReceived).toHaveBeenCalledWith(
            expect.objectContaining({
                address: 'bc1qwatched',
                expectedAmountSat: '7100',
                blockHeight: 900000
            }),
            expect.any(Function)
        );
    });

    it('watches the invoice by hash alone', () => {
        // with the Flow LSP the node invoice is for the Receive amount
        // minus the LSP fee, so no amount can be passed to compare against
        const view = makeView({ value: '0.00007100', satAmount: 7100 });

        view.subscribeInvoice('rhash');

        expect(BackendUtils.watchInvoicePaid).toHaveBeenCalledWith(
            { rHash: 'rhash' },
            expect.any(Function)
        );
        expect(BackendUtils.watchOnchainReceived).not.toHaveBeenCalled();
    });
});

describe('Receive.updateIndex', () => {
    beforeEach(() => jest.clearAllMocks());

    const NEW_ADDRESS = 'bc1qnewaddress';

    // a Lightning-only invoice is on screen and no on-chain address has
    // been generated for it yet
    const makeTabView = (InvoicesStore: any) => {
        const view = new Receive({
            navigation: { navigate: jest.fn() },
            route: { params: {} },
            InvoicesStore: {
                payment_request: 'lnbc100u1example',
                onChainAddress: '',
                getNewAddress: jest.fn(async () => NEW_ADDRESS),
                ...InvoicesStore
            },
            SettingsStore: { settings: {} },
            NodeInfoStore: { nodeInfo: { block_height: 900000 } }
        } as unknown as React.ComponentProps<typeof Receive>);
        // the view is never mounted, so apply state updates directly
        jest.spyOn(view, 'setState').mockImplementation((update: any) => {
            view.state = { ...view.state, ...update };
        });
        return view;
    };

    it.each([
        ['unified', 0],
        ['on-chain', 2]
    ])(
        'watches the address generated when switching to the %s tab',
        async (_tab, selectedIndex) => {
            const view = makeTabView({});
            view.subscribeInvoice('rhash');

            await view.updateIndex(selectedIndex);

            expect(BackendUtils.watchOnchainReceived).toHaveBeenCalledWith(
                expect.objectContaining({ address: NEW_ADDRESS }),
                expect.any(Function)
            );
            // the invoice stays watched
            expect(BackendUtils.watchInvoicePaid).toHaveBeenCalledTimes(1);
            expect(view.unsubscribeInvoiceWatch).toBeDefined();
        }
    );

    it('does not watch anything when the node returns no address', async () => {
        const view = makeTabView({ getNewAddress: jest.fn(async () => {}) });

        await view.updateIndex(2);

        expect(BackendUtils.watchOnchainReceived).not.toHaveBeenCalled();
    });

    it('does not generate an address when switching to the Lightning tab', async () => {
        const view = makeTabView({});

        await view.updateIndex(1);

        expect(view.props.InvoicesStore.getNewAddress).not.toHaveBeenCalled();
        expect(BackendUtils.watchOnchainReceived).not.toHaveBeenCalled();
    });

    it('does not watch the address when the screen unmounts before it resolves', async () => {
        let resolveAddress: (address: string) => void = () => {};
        const view = makeTabView({
            getNewAddress: jest.fn(
                () =>
                    new Promise<string>((resolve) => {
                        resolveAddress = resolve;
                    })
            ),
            reset: jest.fn()
        });
        Object.assign(view.props, { LSPStore: { reset: jest.fn() } });

        const pending = view.updateIndex(2);
        view.componentWillUnmount();
        resolveAddress(NEW_ADDRESS);
        await pending;

        expect(BackendUtils.watchOnchainReceived).not.toHaveBeenCalled();
        expect(view.unsubscribeOnchainWatch).toBeNull();
    });

    it('does not watch the address when the invoice is paid before it resolves', async () => {
        let resolveAddress: (address: string) => void = () => {};
        const view = makeTabView({
            watchedInvoicePaid: false,
            getNewAddress: jest.fn(
                () =>
                    new Promise<string>((resolve) => {
                        resolveAddress = resolve;
                    })
            )
        });

        const pending = view.updateIndex(2);
        view.props.InvoicesStore!.watchedInvoicePaid = true;
        resolveAddress(NEW_ADDRESS);
        await pending;

        expect(BackendUtils.watchOnchainReceived).not.toHaveBeenCalled();
    });
});

describe('Receive LNURL-withdraw LSP fee', () => {
    beforeEach(() => jest.clearAllMocks());

    const pressAlertButton = (text: string) => {
        const buttons = (Alert.alert as jest.Mock).mock.calls[0][2];
        buttons.find((b: any) => b.text === text).onPress();
    };

    it('shows the fee and the amount left, and resolves with the choice', async () => {
        jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        const view = makeView({ value: '50000', satAmount: '50000' });

        const declined = view.confirmLspFee(2000, '50000');
        expect((Alert.alert as jest.Mock).mock.calls[0][1]).toBe(
            'views.Receive.lspFeeConfirmWithdrawal'
        );
        pressAlertButton('general.cancel');
        await expect(declined).resolves.toBe(false);

        (Alert.alert as jest.Mock).mockClear();
        const accepted = view.confirmLspFee(2000, '50000');
        pressAlertButton('general.confirm');
        await expect(accepted).resolves.toBe(true);
    });

    it('explains a fee the withdrawal amount does not cover as added on top', async () => {
        jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        const view = makeView({ value: '1000', satAmount: '1000' });

        const answer = view.confirmLspFee(3000, '1000');
        expect((Alert.alert as jest.Mock).mock.calls[0][1]).toBe(
            'views.Receive.lspFeeOnTopConfirmWithdrawal'
        );
        pressAlertButton('general.confirm');
        await expect(answer).resolves.toBe(true);
    });

    it('passes the confirmation to the store on an NFC withdraw with a keyed-in amount', async () => {
        (getSatAmount as jest.Mock).mockReturnValue(50000);
        (handleAnything as unknown as jest.Mock).mockResolvedValue([
            'Receive',
            {
                lnurlParams: {
                    tag: 'withdrawRequest',
                    defaultDescription: { memo: '' }
                }
            }
        ]);
        const createUnifiedInvoice = jest.fn(() => new Promise(() => {}));
        const view = new Receive({
            navigation: { navigate: jest.fn() },
            route: { params: { amount: '50000' } },
            SettingsStore: { settings: {} },
            NodeInfoStore: { nodeInfo: {} },
            InvoicesStore: { createUnifiedInvoice }
        } as unknown as React.ComponentProps<typeof Receive>);
        // the sats the route amount was converted to when Receive opened
        view.state = { ...view.state, lspIsActive: true, satAmount: 50000 };

        view.validateAddress('lnurl1withdraw');
        await new Promise(process.nextTick);

        expect(createUnifiedInvoice).toHaveBeenCalledWith(
            expect.objectContaining({
                useLsp: true,
                confirmLspFee: view.confirmLspFee
            })
        );
    });
});

const withdrawParams = {
    tag: 'withdrawRequest',
    callback: 'https://card.example/withdraw',
    k1: 'k1',
    minWithdrawable: 1000,
    maxWithdrawable: 1000000,
    defaultDescription: 'card'
};
const WITHDRAW_RESPONSE = ['Receive', { lnurlParams: withdrawParams }];
const CASHU_RESPONSE = ['CashuToken', { token: 'cashuBtoken', decoded: {} }];

const flush = () => new Promise((resolve) => setImmediate(resolve));

// Receive opened from the POS keypad with `amount` in the display unit of
// that moment, already converted to `satAmount`
const makeNfcView = (
    amount: string,
    satAmount: number,
    createFails = false,
    // Receive opened without an amount param, e.g. from the wallet
    params: any = { amount }
) => {
    const navigate = jest.fn();
    const InvoicesStore = {
        createUnifiedInvoice: jest.fn(() =>
            createFails ? Promise.reject(new Error()) : Promise.resolve({})
        ),
        setWatchedInvoicePaid: jest.fn(),
        reset: jest.fn()
    };
    const PosStore = { recordPayment: jest.fn(), clearOrderInvoice: jest.fn() };
    const view = new Receive({
        navigation: { navigate },
        route: { params },
        BalanceStore: { getCombinedBalance: jest.fn() },
        InvoicesStore,
        LSPStore: { reset: jest.fn() },
        ModalStore: {},
        NodeInfoStore: { nodeInfo: { block_height: 900000 } },
        PosStore,
        SettingsStore: { posStatus: 'active', settings: {} }
    } as unknown as React.ComponentProps<typeof Receive>);
    view.state = { ...view.state, value: amount, satAmount, orderId: 'order' };
    return { view, navigate, InvoicesStore, PosStore };
};

describe('Receive NFC scan', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        // the amount under the QR code was tapped, so converting the route
        // param again reads '25.00' as 25 sats
        (getSatAmount as jest.Mock).mockImplementation((amount) =>
            Number(amount || 0)
        );
        (scanNfcTag as jest.Mock).mockResolvedValue('tag text');
        (handleAnything as unknown as jest.Mock).mockResolvedValue(
            WITHDRAW_RESPONSE
        );
    });

    it('asks for the withdraw record of a tag that can also be paid', async () => {
        const { view } = makeNfcView('25.00', 25000);

        await view.scanNfc();
        await flush();

        expect(scanNfcTag).toHaveBeenCalledWith(expect.anything(), 'withdraw');
    });

    it('withdraws the sats of the invoice on screen, not the route param', async () => {
        const { view, navigate, InvoicesStore } = makeNfcView('25.00', 25000);

        await view.scanNfc();
        await flush();

        expect(handleAnything).toHaveBeenCalledWith('tag text', '25000');
        expect(InvoicesStore.createUnifiedInvoice).toHaveBeenCalledWith(
            expect.objectContaining({ value: '25000', lnurl: withdrawParams })
        );
        expect(navigate).not.toHaveBeenCalled();
    });

    it('hands the sats on screen on when creating the invoice fails', async () => {
        const { view, navigate } = makeNfcView('25.00', 25000, true);

        await view.scanNfc();
        await flush();

        expect(navigate).toHaveBeenCalledWith('Receive', {
            satAmount: 25000,
            lnurlParams: withdrawParams
        });
    });

    it('opens the receive screen when no amount was entered', async () => {
        const { view, navigate, InvoicesStore } = makeNfcView('', 0);

        await view.scanNfc();
        await flush();

        expect(InvoicesStore.createUnifiedInvoice).not.toHaveBeenCalled();
        expect(navigate).toHaveBeenCalledWith('Receive', {
            lnurlParams: withdrawParams
        });
    });

    // #5524: an ecash token on a tag did nothing, or showed the error
    it('opens a tapped ecash token outside POS mode', async () => {
        const { view, navigate, InvoicesStore } = makeNfcView('1000', 1000);
        view.props.SettingsStore.posStatus = 'inactive';
        (handleAnything as unknown as jest.Mock).mockResolvedValue(
            CASHU_RESPONSE
        );
        const setState = jest
            .spyOn(view, 'setState')
            .mockImplementation(() => {});

        await view.scanNfc();
        await flush();

        expect(navigate).toHaveBeenCalledWith('CashuToken', CASHU_RESPONSE[1]);
        expect(InvoicesStore.createUnifiedInvoice).not.toHaveBeenCalled();
        expect(setState).not.toHaveBeenCalledWith({ nfcError: true });
    });

    it('shows the NFC error for an ecash token in POS mode', async () => {
        // the token is not tied to the order on screen
        const { view, navigate, InvoicesStore } = makeNfcView('1000', 1000);
        (handleAnything as unknown as jest.Mock).mockResolvedValue(
            CASHU_RESPONSE
        );
        const setState = jest
            .spyOn(view, 'setState')
            .mockImplementation(() => {});

        await view.scanNfc();
        await flush();

        expect(navigate).not.toHaveBeenCalled();
        expect(InvoicesStore.createUnifiedInvoice).not.toHaveBeenCalled();
        expect(setState).toHaveBeenCalledWith({ nfcError: true });
    });
});

// InvoicesStore is shared with whatever Receive view is shown next, so work
// of a view that was left must not land in it
describe('Receive after the view was left', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (getSatAmount as jest.Mock).mockImplementation((amount) =>
            Number(amount || 0)
        );
    });

    it.each([
        ['an amount', '1000', 1000],
        ['no amount', '', 0]
    ])(
        'ignores an LNURL server that answers late, with %s',
        async (_, amount, satAmount) => {
            const { view, navigate, InvoicesStore } = makeNfcView(
                amount,
                satAmount
            );
            let answer: (response: any) => void = () => {};
            (scanNfcTag as jest.Mock).mockResolvedValue('tag text');
            (handleAnything as unknown as jest.Mock).mockReturnValue(
                new Promise((resolve) => (answer = resolve))
            );

            await view.scanNfc();
            view.componentWillUnmount();
            answer(WITHDRAW_RESPONSE);
            await flush();

            expect(InvoicesStore.createUnifiedInvoice).not.toHaveBeenCalled();
            expect(navigate).not.toHaveBeenCalled();
        }
    );

    it('ignores a tag that is read late', async () => {
        const { view } = makeNfcView('1000', 1000);
        let read: (text: string) => void = () => {};
        (scanNfcTag as jest.Mock).mockReturnValue(
            new Promise((resolve) => (read = resolve))
        );

        const scan = view.scanNfc();
        view.componentWillUnmount();
        read('tag text');
        await scan;
        await flush();

        expect(handleAnything).not.toHaveBeenCalled();
    });

    it('starts watchers only while mounted', () => {
        const { view } = makeNfcView('1000', 1000);
        view.componentWillUnmount();

        view.subscribeInvoice('rhash', 'bc1qexample');

        expect(BackendUtils.watchInvoicePaid).not.toHaveBeenCalled();
        expect(BackendUtils.watchOnchainReceived).not.toHaveBeenCalled();
    });

    it('records a late payment for its order without showing it as paid', () => {
        const { view, InvoicesStore, PosStore } = makeNfcView('1000', 1000);
        view.componentWillUnmount();

        view.handlePaymentReceived(1000, { type: 'onchain', tx: 'txid' });

        expect(InvoicesStore.setWatchedInvoicePaid).not.toHaveBeenCalled();
        expect(PosStore.recordPayment).toHaveBeenCalledWith(
            expect.objectContaining({ orderId: 'order', tx: 'txid' })
        );
    });
});

describe('Receive after its params change', () => {
    // watchers report payments until they are unsubscribed, as the
    // backends do
    type Watcher = { key: string; callback: (data: any) => void };
    let active: Watcher[];
    const watch = (key: string, callback: (data: any) => void) => {
        const watcher = { key, callback };
        active.push(watcher);
        return () => {
            active = active.filter((w) => w !== watcher);
        };
    };
    const pay = (key: string, data: any) =>
        active.filter((w) => w.key === key).forEach((w) => w.callback(data));

    beforeEach(() => {
        jest.clearAllMocks();
        active = [];
        (getSatAmount as jest.Mock).mockImplementation((amount) =>
            Number(amount || 0)
        );
        (BackendUtils.watchInvoicePaid as jest.Mock).mockImplementation(
            ({ rHash }, callback) => watch(rHash, callback)
        );
        (BackendUtils.watchOnchainReceived as jest.Mock).mockImplementation(
            ({ address }, callback) => watch(address, callback)
        );
        (scanNfcTag as jest.Mock).mockResolvedValue('tag text');
        (handleAnything as unknown as jest.Mock).mockResolvedValue(
            WITHDRAW_RESPONSE
        );
    });

    afterEach(() => {
        (BackendUtils.watchInvoicePaid as jest.Mock).mockImplementation(() =>
            jest.fn()
        );
        (BackendUtils.watchOnchainReceived as jest.Mock).mockImplementation(
            () => jest.fn()
        );
    });

    // Receive navigating to itself, as the NFC paths in validateAddress do
    const changeParams = async (view: any, params: any) => {
        const prevProps = view.props;
        view.props = {
            ...view.props,
            // componentDidUpdate resets the units for a withdraw request
            UnitsStore: { resetUnits: jest.fn() },
            route: { params }
        };
        jest.spyOn(view, 'setState').mockImplementation((update: any) => {
            view.state = { ...view.state, ...update };
        });
        await view.componentDidUpdate(prevProps);
    };

    it('stops watching the previous invoice after a zero-amount withdraw tap', async () => {
        const { view, navigate, InvoicesStore, PosStore } = makeNfcView('', 0);
        view.subscribeInvoice('rhash-old', 'bc1qold');
        expect(active).toHaveLength(2);

        await view.scanNfc();
        await flush();
        expect(navigate).toHaveBeenCalledWith('Receive', {
            lnurlParams: withdrawParams
        });
        await changeParams(view, navigate.mock.calls[0][1]);
        pay('rhash-old', { amountSat: 25000, preimage: 'pre' });
        pay('bc1qold', { amountSat: 25000, txid: 'txid' });

        expect(InvoicesStore.reset).toHaveBeenCalled();
        expect(InvoicesStore.setWatchedInvoicePaid).not.toHaveBeenCalled();
        expect(PosStore.recordPayment).not.toHaveBeenCalled();
    });

    it('stops watching the previous invoice after a failed withdraw invoice', async () => {
        const { view, navigate, InvoicesStore, PosStore } = makeNfcView(
            '25.00',
            25000,
            true
        );
        view.subscribeInvoice('rhash-old', 'bc1qold');

        await view.scanNfc();
        await flush();
        expect(navigate).toHaveBeenCalledWith('Receive', {
            satAmount: 25000,
            lnurlParams: withdrawParams
        });
        await changeParams(view, navigate.mock.calls[0][1]);
        pay('rhash-old', { amountSat: 25000, preimage: 'pre' });
        pay('bc1qold', { amountSat: 25000, txid: 'txid' });

        expect(InvoicesStore.reset).toHaveBeenCalled();
        expect(InvoicesStore.setWatchedInvoicePaid).not.toHaveBeenCalled();
        expect(PosStore.recordPayment).not.toHaveBeenCalled();
    });

    describe('on a Receive opened without an amount param', () => {
        // the amount, if any, was entered on this screen, so it is only
        // in state
        const makeView = (satAmount: number, createFails = false) =>
            makeNfcView(String(satAmount), satAmount, createFails, {});

        it('stops watching the previous invoice after a zero-amount withdraw tap', async () => {
            const { view, navigate, InvoicesStore, PosStore } = makeView(0);
            view.subscribeInvoice('rhash-old', 'bc1qold');

            await view.scanNfc();
            await flush();
            expect(navigate).toHaveBeenCalledWith('Receive', {
                lnurlParams: withdrawParams
            });
            await changeParams(view, navigate.mock.calls[0][1]);
            pay('rhash-old', { amountSat: 25000, preimage: 'pre' });
            pay('bc1qold', { amountSat: 25000, txid: 'txid' });

            expect(InvoicesStore.reset).toHaveBeenCalled();
            expect(InvoicesStore.setWatchedInvoicePaid).not.toHaveBeenCalled();
            expect(PosStore.recordPayment).not.toHaveBeenCalled();
            // the withdraw form shows the withdraw's maximum and description
            expect(view.state.value).toBe('1000');
            expect(view.state.memo).toBe('card');
        });

        it('stops watching the previous invoice after a failed withdraw invoice', async () => {
            const { view, navigate, InvoicesStore, PosStore } = makeView(
                25000,
                true
            );
            view.subscribeInvoice('rhash-old', 'bc1qold');

            await view.scanNfc();
            await flush();
            expect(navigate).toHaveBeenCalledWith('Receive', {
                satAmount: 25000,
                lnurlParams: withdrawParams
            });
            await changeParams(view, navigate.mock.calls[0][1]);
            pay('rhash-old', { amountSat: 25000, preimage: 'pre' });
            pay('bc1qold', { amountSat: 25000, txid: 'txid' });

            expect(InvoicesStore.reset).toHaveBeenCalled();
            expect(InvoicesStore.setWatchedInvoicePaid).not.toHaveBeenCalled();
            expect(PosStore.recordPayment).not.toHaveBeenCalled();
        });

        it('keeps watching when neither the amount nor the withdraw changes', async () => {
            const { view, InvoicesStore } = makeView(0);
            view.subscribeInvoice('rhash-old');

            await changeParams(view, { selectedIndex: 1 });
            pay('rhash-old', { amountSat: 1000, preimage: 'pre' });

            expect(InvoicesStore.reset).not.toHaveBeenCalled();
            expect(InvoicesStore.setWatchedInvoicePaid).toHaveBeenCalledWith(
                1000
            );
        });
    });

    it('watches no invoice requested before the change', async () => {
        const { view, InvoicesStore, PosStore } = makeNfcView('25.00', 25000);
        let created: (value: any) => void = () => {};
        InvoicesStore.createUnifiedInvoice.mockReturnValue(
            new Promise((resolve) => (created = resolve))
        );
        await view.scanNfc();
        await flush();

        await changeParams(view, { lnurlParams: withdrawParams });
        created({ rHash: 'rhash-old' });
        await flush();
        pay('rhash-old', { amountSat: 25000 });

        expect(BackendUtils.watchInvoicePaid).not.toHaveBeenCalled();
        expect(InvoicesStore.setWatchedInvoicePaid).not.toHaveBeenCalled();
        expect(PosStore.recordPayment).not.toHaveBeenCalled();
    });

    it('still reports the invoice created after the change', async () => {
        const { view, InvoicesStore, PosStore } = makeNfcView('25.00', 25000);
        InvoicesStore.createUnifiedInvoice.mockResolvedValue({
            rHash: 'rhash-old'
        } as any);
        await view.scanNfc();
        await flush();

        await changeParams(view, { lnurlParams: withdrawParams });
        view.subscribeInvoice('rhash-new');
        pay('rhash-new', { amountSat: 1000, preimage: 'pre' });

        expect(InvoicesStore.setWatchedInvoicePaid).toHaveBeenCalledTimes(1);
        expect(InvoicesStore.setWatchedInvoicePaid).toHaveBeenCalledWith(1000);
        expect(PosStore.recordPayment).toHaveBeenCalledTimes(1);
        expect(PosStore.recordPayment).toHaveBeenCalledWith(
            expect.objectContaining({
                orderId: 'order',
                type: 'ln',
                preimage: 'pre'
            })
        );
    });
});

describe('Receive.validateAddress (Pay via NFC)', () => {
    const makeScanView = (amount: string) => {
        const navigation = { navigate: jest.fn() };
        const createUnifiedInvoice = jest.fn(() =>
            Promise.resolve({ rHash: 'rhash' })
        );
        const view = new Receive({
            navigation,
            route: { params: { amount } },
            SettingsStore: { settings: {} },
            InvoicesStore: { createUnifiedInvoice },
            NodeInfoStore: { nodeInfo: { block_height: 900000 } }
        } as unknown as React.ComponentProps<typeof Receive>);
        view.state = { ...view.state, satAmount: Number(amount) };
        view.subscribeInvoice = jest.fn();
        view.setState = jest.fn();
        return { view, navigation, createUnifiedInvoice };
    };

    beforeEach(() => {
        jest.clearAllMocks();
    });

    it.each([
        [
            'an LNURL-pay request',
            'LnurlPay',
            {
                tag: 'payRequest',
                callback: 'https://x.example/cb',
                defaultDescription: 'x'
            }
        ],
        [
            'a Lightning address whose server answers withdrawRequest',
            'LnurlPay',
            {
                tag: 'withdrawRequest',
                callback: 'https://x.example/cb',
                defaultDescription: 'x'
            }
        ],
        [
            'an LNURL-channel request',
            'LnurlChannel',
            { tag: 'channelRequest', defaultDescription: 'x' }
        ],
        [
            'an LNURL-auth request',
            'LnurlAuth',
            { tag: 'login', defaultDescription: 'x' }
        ]
    ])(
        'opens no screen for %s on a zero amount',
        async (_, route, lnurlParams) => {
            (getSatAmount as jest.Mock).mockReturnValue(0);
            (handleAnything as unknown as jest.Mock).mockResolvedValue([
                route,
                { lnurlParams }
            ]);
            const { view, navigation, createUnifiedInvoice } =
                makeScanView('0');

            view.validateAddress('https://x.example/lnurlp/tag');
            await flush();

            expect(navigation.navigate).not.toHaveBeenCalled();
            expect(createUnifiedInvoice).not.toHaveBeenCalled();
            expect(view.setState).toHaveBeenCalledWith({ nfcError: true });
        }
    );

    it('shows the NFC error when the tag cannot be read as a payment code', async () => {
        (getSatAmount as jest.Mock).mockReturnValue(0);
        (handleAnything as unknown as jest.Mock).mockRejectedValue(
            new Error('unsupported')
        );
        const { view, navigation } = makeScanView('0');

        view.validateAddress('hello');
        await flush();

        expect(navigation.navigate).not.toHaveBeenCalled();
        expect(view.setState).toHaveBeenCalledWith({ nfcError: true });
    });

    it('shows the host policy refusal instead of the NFC error', async () => {
        jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        (getSatAmount as jest.Mock).mockReturnValue(0);
        const refusal = Object.assign(new Error('unsafe address'), {
            name: 'UnsafeLnurlError'
        });
        (handleAnything as unknown as jest.Mock).mockRejectedValue(refusal);
        const { view, navigation } = makeScanView('0');

        view.validateAddress('lnurlw://192.168.1.1/w');
        await flush();

        expect(navigation.navigate).not.toHaveBeenCalled();
        expect(Alert.alert).toHaveBeenCalledWith(
            'general.error',
            'unsafe address'
        );
        expect(view.setState).not.toHaveBeenCalledWith({ nfcError: true });
    });

    it('opens no screen for an LNURL-pay request when invoice creation fails', async () => {
        (getSatAmount as jest.Mock).mockReturnValue(5000);
        (handleAnything as unknown as jest.Mock).mockResolvedValue([
            'LnurlPay',
            {
                lnurlParams: {
                    tag: 'payRequest',
                    callback: 'https://x.example/cb',
                    defaultDescription: 'x'
                }
            }
        ]);
        const { view, navigation, createUnifiedInvoice } = makeScanView('5000');
        createUnifiedInvoice.mockImplementation(() =>
            Promise.reject(new Error('offline'))
        );

        view.validateAddress('https://x.example/lnurlp/tag');
        await flush();

        expect(createUnifiedInvoice).not.toHaveBeenCalled();
        expect(navigation.navigate).not.toHaveBeenCalled();
    });

    it('opens the withdraw form for an LNURL-withdraw card on a zero amount', async () => {
        (getSatAmount as jest.Mock).mockReturnValue(0);
        const props = { lnurlParams: withdrawParams };
        (handleAnything as unknown as jest.Mock).mockResolvedValue([
            'Receive',
            props
        ]);
        const { view, navigation } = makeScanView('0');

        view.validateAddress('lnurlw://card.example/w');
        await flush();

        expect(navigation.navigate).toHaveBeenCalledWith('Receive', props);
        expect(view.setState).not.toHaveBeenCalledWith({ nfcError: true });
    });

    it('creates an invoice for the card to pay when an amount is set', async () => {
        (getSatAmount as jest.Mock).mockReturnValue(5000);
        (handleAnything as unknown as jest.Mock).mockResolvedValue([
            'Receive',
            { lnurlParams: withdrawParams }
        ]);
        const { view, navigation, createUnifiedInvoice } = makeScanView('5000');

        view.validateAddress('lnurlw://card.example/w');
        await flush();

        expect(createUnifiedInvoice).toHaveBeenCalledWith(
            expect.objectContaining({
                value: '5000',
                lnurl: withdrawParams
            })
        );
        expect(view.subscribeInvoice).toHaveBeenCalledWith('rhash', undefined);
        expect(navigation.navigate).not.toHaveBeenCalled();
    });
});

// InvoicesStore only shows the invoice of its latest request, so when a
// new amount, NFC tap or Create press starts another one, the older
// request's answer must not be watched, recorded or handed on
describe('Receive invoice requests that were superseded', () => {
    const deferred = () => {
        let resolve: (value: any) => void = () => {};
        let reject: (error: any) => void = () => {};
        const promise = new Promise((res, rej) => {
            resolve = res;
            reject = rej;
        });
        return { promise, resolve, reject };
    };

    beforeEach(() => {
        jest.clearAllMocks();
        (getSatAmount as jest.Mock).mockImplementation((amount) =>
            Number(amount || 0)
        );
    });

    const makeAutoView = (requests: Array<Promise<any>>) => {
        const createUnifiedInvoice = jest.fn();
        requests.forEach((request) =>
            createUnifiedInvoice.mockReturnValueOnce(request)
        );
        const PosStore = {
            getOrderInvoiceById: jest.fn(async (): Promise<any> => undefined),
            canReuseInvoice: jest.fn(() => false),
            recordInvoice: jest.fn()
        };
        const InvoicesStore: any = {
            createUnifiedInvoice,
            // what the store shows: the newer request's invoice
            payment_request: 'lnbc-new',
            reset: jest.fn()
        };
        const view = new Receive({
            navigation: { navigate: jest.fn() },
            route: { params: {} },
            InvoicesStore,
            LSPStore: { reset: jest.fn() },
            PosStore,
            SettingsStore: { settings: {} },
            NodeInfoStore: { nodeInfo: { block_height: 900000 } }
        } as unknown as React.ComponentProps<typeof Receive>);
        view.state = { ...view.state, orderId: 'order' };
        view.subscribeInvoice = jest.fn();
        return { view, PosStore, InvoicesStore };
    };

    it('watches and records only the newer invoice when an older one finishes last', async () => {
        const older = deferred();
        const newer = deferred();
        const { view, PosStore } = makeAutoView([older.promise, newer.promise]);

        view.autoGenerateInvoice('1000');
        await flush();
        view.autoGenerateInvoice('2000');
        await flush();
        newer.resolve({
            rHash: 'hash-new',
            paymentRequest: 'lnbc-new',
            lspFeeSats: 10000
        });
        await flush();
        older.resolve({
            rHash: 'hash-old',
            paymentRequest: 'lnbc-old',
            lspFeeSats: 2000
        });
        await flush();

        expect(view.subscribeInvoice).toHaveBeenCalledTimes(1);
        expect(view.subscribeInvoice).toHaveBeenCalledWith(
            'hash-new',
            undefined
        );
        expect(PosStore.recordInvoice).toHaveBeenCalledTimes(1);
        expect(PosStore.recordInvoice).toHaveBeenCalledWith(
            expect.objectContaining({
                payment_request: 'lnbc-new',
                rHash: 'hash-new',
                amount: '2000',
                // the fee comes with the invoice, so a reopened order
                // shows it again
                lspFeeSats: 10000
            })
        );
    });

    it('records nothing for an invoice that arrives after the view was left', async () => {
        const request = deferred();
        const { view, PosStore } = makeAutoView([request.promise]);

        view.autoGenerateInvoice('1000');
        await flush();
        view.componentWillUnmount();
        // the next sale's invoice is on screen by now
        request.resolve({ rHash: 'hash-old', paymentRequest: 'lnbc-old' });
        await flush();

        expect(PosStore.recordInvoice).not.toHaveBeenCalled();
        expect(view.subscribeInvoice).not.toHaveBeenCalled();
    });

    it('does not create an invoice when the order lookup returns after a newer request', async () => {
        const lookup = deferred();
        const { view, PosStore, InvoicesStore } = makeAutoView([
            new Promise(() => {})
        ]);
        PosStore.getOrderInvoiceById.mockReturnValueOnce(lookup.promise);

        view.autoGenerateInvoice('1000');
        view.autoGenerateInvoice('2000');
        lookup.resolve(undefined);
        await flush();

        expect(InvoicesStore.createUnifiedInvoice).toHaveBeenCalledTimes(1);
        expect(InvoicesStore.createUnifiedInvoice).toHaveBeenCalledWith(
            expect.objectContaining({ value: '2000' })
        );
    });

    it('does not show a reusable order invoice found after a newer request', async () => {
        const lookup = deferred();
        const { view, PosStore, InvoicesStore } = makeAutoView([
            new Promise(() => {})
        ]);
        PosStore.getOrderInvoiceById.mockReturnValueOnce(lookup.promise);
        PosStore.canReuseInvoice.mockReturnValue(true);

        view.autoGenerateInvoice('1000');
        PosStore.getOrderInvoiceById.mockReturnValueOnce(new Promise(() => {}));
        view.autoGenerateInvoice('2000');
        lookup.resolve({ payment_request: 'lnbc-order', rHash: 'hash-order' });
        await flush();

        expect(InvoicesStore.payment_request).toBe('lnbc-new');
        expect(view.subscribeInvoice).not.toHaveBeenCalled();
    });

    describe('Pay via NFC', () => {
        const makeTapView = (requests: Array<Promise<any>>) => {
            const { view, navigate, InvoicesStore } = makeNfcView('1000', 1000);
            requests.forEach((request) =>
                (
                    InvoicesStore.createUnifiedInvoice as jest.Mock
                ).mockReturnValueOnce(request)
            );
            view.subscribeInvoice = jest.fn();
            (handleAnything as unknown as jest.Mock).mockResolvedValue(
                WITHDRAW_RESPONSE
            );
            return { view, navigate };
        };

        it('watches only the invoice of the latest tap', async () => {
            const first = deferred();
            const second = deferred();
            const { view } = makeTapView([first.promise, second.promise]);

            view.validateAddress('tag one');
            await flush();
            view.validateAddress('tag two');
            await flush();
            second.resolve({ rHash: 'hash-two', paymentRequest: 'lnbc-two' });
            await flush();
            first.resolve({ rHash: 'hash-one', paymentRequest: 'lnbc-one' });
            await flush();

            expect(view.subscribeInvoice).toHaveBeenCalledTimes(1);
            expect(view.subscribeInvoice).toHaveBeenCalledWith(
                'hash-two',
                undefined
            );
        });

        it('does not open the withdraw screen when a superseded tap fails', async () => {
            const first = deferred();
            const { view, navigate } = makeTapView([
                first.promise,
                new Promise(() => {})
            ]);

            view.validateAddress('tag one');
            await flush();
            view.validateAddress('tag two');
            await flush();
            first.reject(new Error('superseded'));
            await flush();

            expect(navigate).not.toHaveBeenCalled();
        });
    });
});

// The tag's LNURL server answers whenever it does: by then the staff may
// have read another card, created another invoice or tapped Cancel
describe('Receive NFC lookups that were superseded', () => {
    const deferred = () => {
        let resolve: (value: any) => void = () => {};
        let reject: (error: any) => void = () => {};
        const promise = new Promise((res, rej) => {
            resolve = res;
            reject = rej;
        });
        return { promise, resolve, reject };
    };

    beforeEach(() => {
        jest.clearAllMocks();
        (getSatAmount as jest.Mock).mockImplementation((amount) =>
            Number(amount || 0)
        );
    });

    const setup = () => {
        const nfc = makeNfcView('1000', 1000);
        Object.assign(nfc.PosStore, { recordInvoice: jest.fn() });
        nfc.view.subscribeInvoice = jest.fn();
        nfc.view.setState = jest.fn();
        return nfc;
    };

    it('creates one invoice when an older card answers after a newer one', async () => {
        const { view, InvoicesStore } = setup();
        const cardA = deferred();
        (handleAnything as unknown as jest.Mock)
            .mockReturnValueOnce(cardA.promise)
            .mockResolvedValueOnce(WITHDRAW_RESPONSE);

        view.validateAddress('card A');
        view.validateAddress('card B');
        await flush();
        cardA.resolve(WITHDRAW_RESPONSE);
        await flush();

        expect(InvoicesStore.createUnifiedInvoice).toHaveBeenCalledTimes(1);
    });

    it('does not withdraw for a card that answers after a newer invoice was requested', async () => {
        const { view, InvoicesStore } = setup();
        const cardA = deferred();
        (handleAnything as unknown as jest.Mock).mockReturnValueOnce(
            cardA.promise
        );

        view.validateAddress('card A');
        view.autoGenerateInvoice('2000');
        await flush();
        cardA.resolve(WITHDRAW_RESPONSE);
        await flush();

        expect(InvoicesStore.createUnifiedInvoice).toHaveBeenCalledTimes(1);
        expect(InvoicesStore.createUnifiedInvoice).not.toHaveBeenCalledWith(
            expect.objectContaining({ lnurl: withdrawParams })
        );
    });

    it.each([
        ['a withdraw card', () => Promise.resolve(WITHDRAW_RESPONSE)],
        [
            'another payment code',
            () =>
                Promise.resolve([
                    'LnurlPay',
                    { lnurlParams: { tag: 'payRequest' } }
                ])
        ],
        ['an unreadable tag', () => Promise.reject(new Error('unsupported'))]
    ])('does nothing with %s answered after Cancel', async (_, answer) => {
        const { view, navigate, InvoicesStore } = setup();
        const lookup = deferred();
        (handleAnything as unknown as jest.Mock).mockReturnValueOnce(
            lookup.promise
        );

        view.validateAddress('card A');
        view.cleanup();
        answer().then(lookup.resolve, lookup.reject);
        await flush();

        expect(InvoicesStore.createUnifiedInvoice).not.toHaveBeenCalled();
        expect(navigate).not.toHaveBeenCalled();
        expect(view.setState).not.toHaveBeenCalled();
    });

    it.each([
        ['is created', (request: any) => request.resolve({ rHash: 'hash-a' })],
        ['fails', (request: any) => request.reject(new Error('offline'))]
    ])(
        'starts no watcher and opens nothing when a cancelled invoice %s',
        async (_, settle) => {
            const { view, navigate, InvoicesStore } = setup();
            const request = deferred();
            InvoicesStore.createUnifiedInvoice.mockReturnValueOnce(
                request.promise as Promise<any>
            );
            (handleAnything as unknown as jest.Mock).mockResolvedValueOnce(
                WITHDRAW_RESPONSE
            );

            view.validateAddress('card A');
            await flush();
            expect(InvoicesStore.createUnifiedInvoice).toHaveBeenCalled();
            view.cleanup();
            settle(request);
            await flush();

            expect(view.subscribeInvoice).not.toHaveBeenCalled();
            expect(navigate).not.toHaveBeenCalled();
        }
    );

    it('still watches the invoice on screen after a tap that is not a withdraw', async () => {
        const { view, InvoicesStore } = setup();
        const shown = deferred();
        InvoicesStore.createUnifiedInvoice.mockReturnValueOnce(
            shown.promise as Promise<any>
        );
        (handleAnything as unknown as jest.Mock).mockResolvedValueOnce([
            'LnurlPay',
            { lnurlParams: { tag: 'payRequest' } }
        ]);

        view.autoGenerateInvoice('1000');
        await flush();
        view.validateAddress('not a card');
        await flush();
        expect(InvoicesStore.createUnifiedInvoice).toHaveBeenCalledTimes(1);
        shown.resolve({ rHash: 'hash-shown', paymentRequest: 'lnbc-shown' });
        await flush();

        expect(view.setState).toHaveBeenCalledWith({ nfcError: true });
        expect(view.subscribeInvoice).toHaveBeenCalledWith(
            'hash-shown',
            undefined
        );
    });
});

// What the payer and the user see next to an LSP-wrapped invoice: the fee
// row and the amount under the QR. Both have to come from the quote the
// shown invoice was priced with.
describe('Receive LSP fee shown with the invoice', () => {
    beforeEach(() => jest.clearAllMocks());

    const collect = (node: any, out: any[] = []): any[] => {
        if (Array.isArray(node)) {
            node.forEach((n) => collect(n, out));
        } else if (node && typeof node === 'object' && node.props) {
            out.push(node);
            collect(node.props.children, out);
        }
        return out;
    };

    const makeShownView = ({
        invoicesStore,
        lspStore,
        posStore,
        satAmount
    }: {
        invoicesStore: any;
        lspStore: any;
        posStore?: any;
        satAmount: string;
    }) => {
        const view = new Receive({
            navigation: { navigate: jest.fn(), addListener: jest.fn() },
            route: { params: {} },
            SettingsStore: { settings: {}, implementation: 'embedded-lnd' },
            NodeInfoStore: { nodeInfo: {}, testnet: false },
            // the same object, so the test sees what the view writes to it
            InvoicesStore: Object.assign(invoicesStore, {
                onChainAddress: null,
                creatingInvoice: false,
                creatingInvoiceError: false,
                ...invoicesStore
            }),
            LSPStore: { flow_error_msg: '', ...lspStore },
            PosStore: posStore,
            UnitsStore: {},
            LightningAddressStore: {},
            ChannelsStore: {},
            ModalStore: {}
        } as unknown as React.ComponentProps<typeof Receive>);
        view.state = {
            ...view.state,
            selectedIndex: 1,
            satAmount,
            value: satAmount,
            initialLoad: false
        };
        return view;
    };

    const shown = (view: any) => {
        const elements = collect(view.render());
        const feeRow = elements.find(
            (e) => e.type === 'Amount' && e.props.fixedUnits === 'sats'
        );
        const qr = elements.find((e) => e.type === 'CollapsedQR');
        return {
            fee: feeRow?.props.sats,
            qrAmount: qr?.props.satAmount?.toString()
        };
    };

    it('shows the fee the invoice was priced with after a later quote replaces the shared one', () => {
        // invoice for 1,000 sats wrapped with a 10,000 sat fee on top; a
        // later fee request (e.g. a Swaps preview) left 2,000 in LSPStore
        const view = makeShownView({
            invoicesStore: {
                payment_request: 'lnbc-wrapped',
                payment_request_amt: '1000',
                payment_request_lsp_fee: 10000
            },
            lspStore: { zeroConfFee: 2000 },
            satAmount: '1000'
        });

        expect(shown(view)).toEqual({ fee: 10000, qrAmount: '11000' });
    });

    it('shows the recorded fee for a reused POS invoice, not the last quote', async () => {
        // order A (1,000 sats, 10,000 fee on top) is reopened after order B
        // (50,000 sats, 2,000 fee) left its quote and amount in the stores
        const invoicesStore: any = {
            payment_request: null,
            payment_request_amt: '50000',
            payment_request_lsp_fee: 2000,
            createUnifiedInvoice: jest.fn(),
            showStoredInvoice: jest.fn(
                ({ paymentRequest, amount, lspFeeSats }: any) => {
                    invoicesStore.payment_request = paymentRequest;
                    invoicesStore.payment_request_amt = amount;
                    invoicesStore.payment_request_lsp_fee = lspFeeSats;
                }
            )
        };
        const posStore = {
            getOrderInvoiceById: jest.fn(() =>
                Promise.resolve({
                    orderId: 'A',
                    payment_request: 'lnbc-wrapped-a',
                    lspFeeSats: 10000,
                    rHash: 'hash-a',
                    exchangeRate: '',
                    amount: '1000',
                    tip: '',
                    createdAt: 0,
                    expirySeconds: '3600'
                })
            ),
            canReuseInvoice: jest.fn(() => true)
        };
        const view = makeShownView({
            invoicesStore,
            lspStore: { zeroConfFee: 2000 },
            posStore,
            satAmount: '1000'
        });
        view.state = { ...view.state, orderId: 'A' };

        view.autoGenerateInvoice('1000');
        await new Promise(process.nextTick);

        expect(invoicesStore.createUnifiedInvoice).not.toHaveBeenCalled();
        expect(invoicesStore.showStoredInvoice).toHaveBeenCalledWith({
            paymentRequest: 'lnbc-wrapped-a',
            amount: '1000',
            lspFeeSats: 10000
        });
        expect(invoicesStore.payment_request).toBe('lnbc-wrapped-a');
        expect(shown(view)).toEqual({ fee: 10000, qrAmount: '11000' });
    });

    // React Native throws when a string or number is a direct child of
    // anything but Text; the test renderer does not, so collect them.
    // React drops empty strings before they reach the host, so '' is fine.
    const bareText = (
        node: any,
        insideText = false,
        out: any[] = []
    ): any[] => {
        if (Array.isArray(node)) {
            node.forEach((n) => bareText(n, insideText, out));
        } else if (
            (typeof node === 'string' && node !== '') ||
            typeof node === 'number'
        ) {
            if (!insideText) out.push(node);
        } else if (node && typeof node === 'object' && node.props) {
            bareText(
                node.props.children,
                insideText || node.type === 'Text',
                out
            );
        }
        return out;
    };

    const texts = (view: any) =>
        collect(view.render())
            .filter((e) => e.type === 'Text')
            .flatMap((e) => [].concat(e.props.children));

    it('shows the wrapped-invoice note for a fee of 0, with no bare text outside Text', () => {
        const view = makeShownView({
            invoicesStore: {
                payment_request: 'lnbc-wrapped',
                payment_request_amt: '1000',
                payment_request_lsp_fee: 0
            },
            lspStore: {},
            satAmount: '1000'
        });

        expect(bareText(view.render())).toEqual([]);
        expect(texts(view)).toContain(
            'views.Receive.lspExplainerZeroFeeWrapper'
        );
        expect(shown(view)).toEqual({ fee: undefined, qrAmount: '1000' });
    });

    it('renders no bare text outside Text for a fee on top', () => {
        const view = makeShownView({
            invoicesStore: {
                payment_request: 'lnbc-wrapped',
                payment_request_amt: '1000',
                payment_request_lsp_fee: 10000
            },
            lspStore: {},
            satAmount: '1000'
        });

        expect(bareText(view.render())).toEqual([]);
    });

    describe('with LSPS2 in use', () => {
        const backend = BackendUtils as any;
        let lsps2 = true;

        beforeEach(() => {
            lsps2 = true;
            backend.isLsps2Active = () => lsps2;
        });

        afterEach(() => {
            delete backend.isLsps2Active;
        });

        // the tappable box whose text includes key
        const boxWith = (view: any, key: string) =>
            collect(view.render()).find(
                (e) =>
                    e.type === TouchableOpacity &&
                    collect(e.props.children).some(
                        (c) =>
                            c.type === 'Text' &&
                            [].concat(c.props.children).includes(key as never)
                    )
            );

        const invoiceWithFee = (fee: number) =>
            makeShownView({
                invoicesStore: {
                    payment_request: 'lnbc-jit',
                    payment_request_amt: '100000',
                    payment_request_lsp_fee: fee
                },
                lspStore: {},
                satAmount: '100000'
            });

        it('shows any LSPS2 fee as a channel setup fee, without the Flow link', () => {
            // under 1,000 sats Flow's fee would read as a routing fee
            const view = invoiceWithFee(500);

            expect(texts(view)).not.toContain('general.tapToLearnMore');
            expect(
                boxWith(view, 'views.Receive.lspExplainer')?.props.disabled
            ).toBe(true);
        });

        it("keeps Flow's fee box and its link", () => {
            lsps2 = false;
            const view = invoiceWithFee(500);

            expect(texts(view)).toContain('general.tapToLearnMore');
            expect(
                boxWith(view, 'views.Receive.lspExplainerRouting')?.props
                    .disabled
            ).toBe(false);
        });

        const enteringAmount = () => {
            const view = makeShownView({
                invoicesStore: { payment_request: null },
                lspStore: {},
                satAmount: '45000'
            });
            view.state = { ...view.state, lspIsActive: true };
            return view;
        };

        it('explains the JIT channel without the Flow minimum or link', () => {
            const view = enteringAmount();
            view.state = { ...view.state, needInbound: true };

            const shownTexts = texts(view);
            expect(shownTexts).toContain(
                'views.Wallet.KeypadPane.lsps2Explainer'
            );
            expect(shownTexts).not.toContain(
                'views.Wallet.KeypadPane.lspExplainerFirstChannel'
            );
            expect(shownTexts).not.toContain('general.tapToLearnMore');
            expect(
                boxWith(view, 'views.Wallet.KeypadPane.lsps2Explainer')?.props
                    .disabled
            ).toBe(true);
        });

        describe('the invoice form', () => {
            // memo, expiry and the Create invoice press, as the form sends them
            beforeEach(() => {
                backend.supportsSettingInvoiceExpiration = () => true;
            });

            afterEach(() => {
                delete backend.supportsSettingInvoiceExpiration;
            });

            const createFrom = (state: any) => {
                const createUnifiedInvoice = jest.fn(() => Promise.resolve());
                const view = makeShownView({
                    invoicesStore: {
                        payment_request: null,
                        createUnifiedInvoice
                    },
                    lspStore: { reset: jest.fn() },
                    satAmount: '45000'
                });
                view.state = {
                    ...view.state,
                    lspIsActive: true,
                    memo: 'coffee',
                    expiry: '1',
                    timePeriod: 'Days',
                    expirySeconds: '86400',
                    ...state
                };
                const elements = collect(view.render());
                const button = elements.find(
                    (e) =>
                        e.type === 'Button' &&
                        `${e.props.title}`.startsWith(
                            'views.Receive.createInvoice'
                        )
                );
                const expiry = elements.find(
                    (e) =>
                        e.type === 'Accordion' &&
                        e.props.id === 'receive-expiration'
                );
                button.props.onPress();
                return {
                    request: (createUnifiedInvoice.mock.calls[0] as any)[0],
                    expiryLocked: expiry.props.disabled
                };
            };

            it('keeps the memo and expiry of a plain invoice under LSPS2', () => {
                const { request, expiryLocked } = createFrom({
                    needInbound: false
                });

                expect(request.memo).toEqual('coffee');
                expect(request.expirySeconds).toEqual('86400');
                expect(expiryLocked).toBe(false);
            });

            it('keeps the memo but locks the expiry when a JIT channel is bought', () => {
                const { request, expiryLocked } = createFrom({
                    needInbound: true
                });

                expect(request.memo).toEqual('coffee');
                expect(request.expirySeconds).toEqual('3600');
                expect(expiryLocked).toBe(true);
            });

            it("keeps Flow's limits for the invoice Flow wraps", () => {
                lsps2 = false;
                const { request, expiryLocked } = createFrom({
                    needInbound: false
                });

                expect(request.memo).toEqual('');
                expect(request.expirySeconds).toEqual('3600');
                expect(expiryLocked).toBe(true);
            });
        });

        it('compares the amount with the inbound a JIT channel is bought against', () => {
            const view = enteringAmount();
            // 47,650 of inbound, of which 43,650 is left after the margin
            Object.assign((view.props as any).ChannelsStore, {
                totalInbound: 47650,
                inboundForReceive: 43650
            });
            view.setState = jest.fn();
            const amountInput = collect(view.render()).find(
                (e) => e.type === 'AmountInput'
            );

            amountInput.props.onAmountChange('45000', '45000');
            expect(view.setState).toHaveBeenLastCalledWith(
                expect.objectContaining({ needInbound: true })
            );

            amountInput.props.onAmountChange('40000', '40000');
            expect(view.setState).toHaveBeenLastCalledWith(
                expect.objectContaining({ needInbound: false })
            );
        });

        describe('the LSP switch', () => {
            beforeEach(() => {
                backend.supportsFlowLSP = () => true;
            });

            afterEach(() => {
                delete backend.supportsFlowLSP;
            });

            // the form with the LSP on and an amount above the inbound
            const formWithLspOn = () => {
                const clearUnified = jest.fn();
                const view = makeShownView({
                    invoicesStore: { payment_request: null, clearUnified },
                    lspStore: {},
                    satAmount: '45000'
                });
                Object.assign((view.props as any).ChannelsStore, {
                    channels: [],
                    inboundForReceive: 43650
                });
                (view.props as any).SettingsStore.updateSettings = jest.fn(() =>
                    Promise.resolve()
                );
                view.state = {
                    ...view.state,
                    enableLSP: true,
                    lspIsActive: true,
                    lspNotConfigured: false,
                    needInbound: true
                };
                return { view, clearUnified };
            };

            const lspSwitch = (view: any) =>
                collect(view.render()).find((e) => e.type === 'Switch');

            const memoInput = (view: any) =>
                collect(view.render()).find(
                    (e) =>
                        e.type === 'TextInput' &&
                        e.props.placeholder === 'views.Receive.memoPlaceholder'
                );

            const switchInfo = (view: any) =>
                collect(view.render()).find(
                    (e) =>
                        e.type === 'Text' &&
                        e.props.children === 'views.Settings.LSP.enableLSP'
                ).props;

            it("drops the JIT explainer and the LSP's error when switched off", async () => {
                const { view, clearUnified } = formWithLspOn();
                view.setState = jest.fn();

                await lspSwitch(view).props.onValueChange();

                expect(view.setState).toHaveBeenCalledWith(
                    expect.objectContaining({
                        enableLSP: false,
                        lspIsActive: false,
                        needInbound: false
                    })
                );
                expect(clearUnified).toHaveBeenCalled();
            });

            it('asks for a channel again when switched back on', async () => {
                const { view } = formWithLspOn();
                view.state = {
                    ...view.state,
                    enableLSP: false,
                    lspIsActive: false,
                    needInbound: false
                };
                view.setState = jest.fn();

                await lspSwitch(view).props.onValueChange();

                expect(view.setState).toHaveBeenCalledWith(
                    expect.objectContaining({
                        lspIsActive: true,
                        needInbound: true
                    })
                );
            });

            it('shows the memo, which an LSPS2 invoice keeps', () => {
                const { view } = formWithLspOn();

                expect(memoInput(view)).toBeDefined();
            });

            it('hides the memo when Flow wraps the invoice', () => {
                lsps2 = false;
                const { view } = formWithLspOn();

                expect(memoInput(view)).toBeUndefined();
            });

            it('explains LSPS2 channels, not wrapped invoices', () => {
                const { view } = formWithLspOn();
                const info = switchInfo(view);

                expect(info.infoModalText).toEqual([
                    'views.Receive.lspSwitchExplainer1',
                    'views.Receive.lsps2SwitchExplainer'
                ]);
                expect(
                    info.infoModalAdditionalButtons.map((b: any) => b.title)
                ).toEqual(['views.Settings.LSP.lsps2Spec']);
            });

            it("keeps Flow's explanation when Flow wraps the invoice", () => {
                lsps2 = false;
                const { view } = formWithLspOn();
                const info = switchInfo(view);

                expect(info.infoModalText).toEqual([
                    'views.Receive.lspSwitchExplainer1',
                    'views.Receive.lspSwitchExplainer2'
                ]);
                info.infoModalAdditionalButtons[0].callback();
                expect(view.props.navigation.navigate).toHaveBeenCalledWith(
                    'LspExplanationOverview'
                );
            });
        });
    });
});

// Receive screens without an on-chain part must not ask for an address:
// it is never shown, and a failed request would put an address error on a
// Lightning-only screen
describe('Receive Lightning-only invoices with Unified as the default type', () => {
    const backend = BackendUtils as any;

    beforeEach(() => {
        backend.createInvoice = jest.fn(async () => ({
            payment_request: 'lnbc-ln-only',
            r_hash: 'aa'
        }));
        backend.getNewAddress = jest.fn(async () => ({
            address: 'bcrt1-unified'
        }));
    });

    afterEach(() => {
        delete backend.createInvoice;
        delete backend.getNewAddress;
    });

    const createWith = async ({
        params = {},
        posStatus,
        pos
    }: {
        params?: any;
        posStatus?: string;
        pos?: any;
    }) => {
        const settings = {
            invoices: { defaultInvoiceType: 'unified' },
            ...(pos ? { pos } : {})
        };
        const invoicesStore = new InvoicesStore(
            { settings } as any,
            { resetFee: jest.fn(), clearFee: jest.fn() } as any,
            {} as any,
            {} as any
        );
        const view = new Receive({
            navigation: { navigate: jest.fn() },
            route: { params },
            InvoicesStore: invoicesStore,
            LSPStore: { reset: jest.fn() },
            PosStore: {},
            SettingsStore: { posStatus, settings },
            NodeInfoStore: { nodeInfo: { block_height: 900000 } }
        } as unknown as React.ComponentProps<typeof Receive>);
        view.subscribeInvoice = jest.fn();

        view.autoGenerateInvoice('1000');
        await flush();
        await flush();
        expect(backend.createInvoice).toHaveBeenCalledTimes(1);
        return { view, invoicesStore };
    };

    it('asks for an address for a unified invoice', async () => {
        const { view } = await createWith({});
        expect(backend.getNewAddress).toHaveBeenCalledTimes(1);
        expect(view.subscribeInvoice).toHaveBeenCalledWith(
            'aa',
            'bcrt1-unified'
        );
    });

    it('asks for no address when opened from the Lightning balance', async () => {
        const { view, invoicesStore } = await createWith({
            params: { forceLn: true }
        });
        expect(backend.getNewAddress).not.toHaveBeenCalled();
        expect(view.subscribeInvoice).toHaveBeenCalledWith('aa', undefined);
        expect(invoicesStore.payment_request).toBe('lnbc-ln-only');
        expect(invoicesStore.error_msg).toBeNull();
    });

    it('asks for no address in POS set to Lightning only', async () => {
        await createWith({
            posStatus: 'active',
            pos: { confirmationPreference: 'lnOnly' }
        });
        expect(backend.getNewAddress).not.toHaveBeenCalled();
    });
});

// An LNURL-withdraw that reaches an already open Receive (new route params)
describe('Receive.componentDidUpdate LNURL-withdraw', () => {
    afterEach(() => (getSatAmount as jest.Mock).mockReset());

    it('converts maxWithdrawable in sats, not in the unit the screen was showing', async () => {
        // the screen shows USD; getSatAmount reads its input in that unit
        // until resetUnits() switches it to sats
        let units = 'fiat';
        (getSatAmount as jest.Mock).mockImplementation((x: string | number) =>
            units === 'fiat' ? Number(x) * 1000 : Number(x)
        );
        const UnitsStore = { resetUnits: jest.fn(() => (units = 'sats')) };
        const prevProps: any = { route: { params: {} } };
        const view = new Receive({
            navigation: { navigate: jest.fn() },
            route: {
                params: {
                    amount: '',
                    lnurlParams: {
                        tag: 'withdrawRequest',
                        maxWithdrawable: 25000000,
                        minWithdrawable: 1000,
                        defaultDescription: 'card'
                    }
                }
            },
            InvoicesStore: { reset: jest.fn() },
            UnitsStore,
            ChannelsStore: { totalInbound: 30000 },
            SettingsStore: { settings: {} }
        } as unknown as React.ComponentProps<typeof Receive>);
        view.state = { ...view.state, lspIsActive: true };
        view.setState = jest.fn();

        await view.componentDidUpdate(prevProps);

        expect(UnitsStore.resetUnits).toHaveBeenCalled();
        expect(view.setState).toHaveBeenCalledWith(
            expect.objectContaining({
                memo: 'card',
                value: '25000',
                satAmount: 25000,
                // 25,000 sats fit in the 30,000 sats of inbound liquidity
                needInbound: false
            })
        );
    });
});

// Collects every string in an element tree without mounting it
const strings = (node: any, out: string[] = []): string[] => {
    if (typeof node === 'string') out.push(node);
    else if (Array.isArray(node)) node.forEach((n) => strings(n, out));
    else if (node?.props)
        Object.values(node.props).forEach((v) => strings(v, out));
    return out;
};

describe('Receive LNURL-withdraw', () => {
    // render() asks the backend what it supports
    beforeAll(() =>
        [
            'isLNDBased',
            'supportsAMP',
            'supportsAddressTypeSelection',
            'supportsBolt11BlindedRoutes',
            'supportsCustomPreimages',
            'supportsFlowLSP',
            'supportsLightningAddress',
            'supportsNestedSegWit',
            'supportsOnchainReceiving',
            'supportsSettingInvoiceExpiration',
            'supportsTaproot'
        ].forEach(
            (name) => ((BackendUtils as any)[name] = jest.fn(() => false))
        )
    );

    const renderText = (invoicesStore: any) => {
        const view = new Receive({
            navigation: { navigate: jest.fn() },
            route: {
                params: {
                    lnurlParams: {
                        tag: 'withdrawRequest',
                        k1: 'k1',
                        // js-lnurl's getDomain reads faucet.example out of
                        // this, but the request goes to other.example
                        callback:
                            'https://other.example\\@faucet.example/withdraw',
                        domain: 'faucet.example'
                    }
                }
            },
            InvoicesStore: invoicesStore,
            SettingsStore: { settings: {} },
            UnitsStore: {},
            LightningAddressStore: {},
            LSPStore: {},
            NodeInfoStore: { nodeInfo: { block_height: 900000 } }
        } as unknown as React.ComponentProps<typeof Receive>);
        view.state = { ...view.state, initialLoad: false };
        return strings(view.render()).join('\n');
    };

    it('names the host the withdraw callback is sent to', () => {
        const text = renderText({});

        expect(text).toContain(
            'views.Receive.createInvoiceAndSubmitTo other.example'
        );
        expect(text).not.toContain('faucet.example');
    });

    it('names the host the invoice was sent to', () => {
        const text = renderText({ payment_request: 'lnbcrt1' });

        expect(text).toContain(
            'views.Receive.successCreateAndSentTo other.example'
        );
        expect(text).not.toContain('faucet.example');
    });
});

describe('Receive under LSPS2', () => {
    // the mocked BackendUtils answers from this object first
    const backend = BackendUtils as any;

    beforeEach(() => {
        jest.clearAllMocks();
        (getSatAmount as jest.Mock).mockImplementation((amount) =>
            Number(amount || 0)
        );
    });

    afterEach(() => {
        delete backend.isLsps2Active;
        delete backend.supportsFlowLSP;
    });

    const autoGenerate = async (lsps2Active: boolean) => {
        backend.isLsps2Active = () => lsps2Active;
        const createUnifiedInvoice = jest.fn(
            (_request: any) => new Promise(() => {})
        );
        const view = new Receive({
            navigation: { navigate: jest.fn() },
            route: { params: {} },
            InvoicesStore: { createUnifiedInvoice },
            PosStore: {},
            SettingsStore: { settings: {} },
            NodeInfoStore: { nodeInfo: {} }
        } as unknown as React.ComponentProps<typeof Receive>);

        view.autoGenerateInvoice(
            '50000',
            'coffee',
            '86400',
            false,
            true,
            false,
            undefined,
            true
        );
        await new Promise(process.nextTick);
        return createUnifiedInvoice.mock.calls[0][0];
    };

    it('keeps the memo and options on an invoice it generates itself', async () => {
        expect(await autoGenerate(true)).toMatchObject({
            memo: 'coffee',
            expirySeconds: '86400',
            ampInvoice: true,
            useLsp: true
        });
    });

    it("drops them on Flow's wrapped invoice", async () => {
        expect(await autoGenerate(false)).toMatchObject({
            memo: '',
            ampInvoice: false,
            useLsp: true
        });
    });

    // regtest and plain signet have no Flow host (#5681)
    it.each([
        ['with a Flow host', { flowLspNotConfigured: false }],
        ['on a network with no Flow host', { flowLspNotConfigured: true }]
    ])(
        'compares an LNURL withdrawal with the inbound a JIT channel is bought against, %s',
        async (_, flowFlag) => {
            backend.isLsps2Active = () => true;
            backend.supportsFlowLSP = () => true;
            const view = new Receive({
                navigation: { navigate: jest.fn(), addListener: jest.fn() },
                route: {
                    params: {
                        lnurlParams: {
                            ...withdrawParams,
                            maxWithdrawable: 45_000_000
                        }
                    }
                },
                InvoicesStore: { reset: jest.fn() },
                SettingsStore: {
                    settings: {},
                    getSettings: jest.fn(async () => ({ enableLSP: true }))
                },
                LightningAddressStore: { status: jest.fn() },
                LSPStore: { info: { pubkey: 'lsp' } },
                NodeInfoStore: {
                    nodeInfo: {},
                    flowLspNotConfigured: () => ({
                        ...flowFlag,
                        lspNotConfigured: false
                    })
                },
                // 47,650 of inbound, 43,650 after the per-channel margin
                ChannelsStore: {
                    totalInbound: 47650,
                    inboundForReceive: 43650
                },
                UnitsStore: { resetUnits: jest.fn() }
            } as unknown as React.ComponentProps<typeof Receive>);
            jest.spyOn(view, 'setState').mockImplementation((update: any) => {
                view.state = { ...view.state, ...update };
            });

            await view.componentDidMount();

            expect(view.state.satAmount).toEqual(45000);
            expect(view.state.lspIsActive).toBe(true);
            expect(view.state.needInbound).toBe(true);
        }
    );
});
