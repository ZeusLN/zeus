jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('react-native-safe-area-context', () => ({
    SafeAreaView: 'SafeAreaView'
}));
jest.mock('../NavigationService', () => ({
    getRouteStack: () => []
}));
jest.mock('../utils/DonationUtils', () => ({ loadDonationLnurl: jest.fn() }));
jest.mock('./LnurlPay/Success', () => 'LnurlPaySuccess');
jest.mock('../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress, disabled }: any) => (
        <Pressable role="button" onPress={onPress} disabled={disabled}>
            <Text>{title}</Text>
        </Pressable>
    );
});
jest.mock('../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../components/layout/Row', () => ({ Row: 'Row' }));
jest.mock('../components/PaymentSuccessView', () => 'PaymentSuccessView');
jest.mock('../components/PaymentErrorView', () => 'PaymentErrorView');
jest.mock('../components/PendingAnimation', () => 'PendingAnimation');
jest.mock('../components/DonationInfoModal', () => 'DonationInfoModal');
jest.mock('../components/SendingLoadingView', () => 'SendingLoadingView');
jest.mock('../components/DonationGiftIcon', () => 'DonationGiftIcon');
jest.mock('../components/PaymentDetailsSheet', () => 'PaymentDetailsSheet');
jest.mock('../components/sendingStyles', () => ({
    sendingStyles: { content: {}, buttons: {} }
}));
jest.mock('../stores/BalanceStore', () => ({}));
jest.mock('../stores/ChannelsStore', () => ({}));
jest.mock('../stores/ContactStore', () => ({}));
jest.mock('../stores/LnurlPayStore', () => ({}));
jest.mock('../stores/PaymentsStore', () => ({}));
jest.mock('../stores/TransactionsStore', () => ({}));
jest.mock('../stores/NodeInfoStore', () => ({}));
jest.mock('../utils/Base64Utils', () => ({}));
jest.mock('../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        isLocalWallet: () => false,
        isLNDBased: () => false,
        supportsChannelManagement: jest.fn(() => false)
    }
}));
jest.mock('../utils/ContactUtils', () => ({
    __esModule: true,
    default: { findContactByLightningAddress: () => undefined }
}));
jest.mock('../utils/LocaleUtils');
jest.mock('../utils/ThemeUtils', () => ({
    // a distinct value for the background color so tests can tell it apart
    themeColor: (color: string) =>
        color === 'background' ? '#0d1b2a' : '#000000'
}));
jest.mock('../storage', () => ({
    getItem: jest.fn().mockResolvedValue('')
}));
jest.mock('../stores/Stores');
jest.mock('../assets/images/SVG/wordmark-black.svg', () => 'Wordmark');
jest.mock('../utils/AmountUtils', () => ({ getFeePercentage: jest.fn() }));

import * as React from 'react';
import { BackHandler, StyleSheet } from 'react-native';
import {
    act,
    fireEvent,
    render,
    screen,
    waitFor,
    within
} from '@testing-library/react-native';
import { observable } from 'mobx';
import BackendUtils from '../utils/BackendUtils';
import { loadDonationLnurl } from '../utils/DonationUtils';
import { getFeePercentage } from '../utils/AmountUtils';
import Payment from '../models/Payment';
import Storage from '../storage';
import SendingLightning from './SendingLightning';

const TRY_AGAIN = 'views.SendingLightning.tryAgain';
const GO_TO_WALLET = 'views.SendingLightning.goToWallet';

const renderView = async (
    transactionsState: Record<string, any>,
    LnurlPayStore: Record<string, any> = {},
    wrapStore: (store: Record<string, any>) => Record<string, any> = (store) =>
        store
) => {
    const TransactionsStore = wrapStore({
        loading: false,
        error: false,
        error_msg: null,
        payment_hash: null,
        payment_preimage: null,
        payment_fee: null,
        payment_error: null,
        noteKey: null,
        paymentDuration: null,
        status: null,
        ...transactionsState
    });
    const navigation = {
        goBack: jest.fn(),
        popTo: jest.fn(),
        isFocused: jest.fn(() => true),
        addListener: jest.fn(() => jest.fn())
    };
    await render(
        <SendingLightning
            {...({
                navigation,
                route: { key: 'SendingLightning', name: 'SendingLightning' },
                TransactionsStore,
                ContactStore: { contacts: [] },
                LnurlPayStore,
                NodeInfoStore: { nodeInfo: {} }
            } as any)}
        />
    );
    return navigation;
};

const hosts = (type: string) =>
    screen.container.queryAll((n) => n.type === type);

describe('SendingLightning retry', () => {
    it('does not offer Try Again while the payment is in transit', async () => {
        // what TransactionsStore holds after LdkNode reports a keysend or
        // BOLT 12 payment still pending at its timeout
        const navigation = await renderView({ status: 'IN_FLIGHT' });

        expect(
            screen.queryByRole('button', { name: TRY_AGAIN })
        ).not.toBeOnTheScreen();
        expect(
            screen.getByText('views.SendingLightning.inTransit')
        ).toBeOnTheScreen();

        await fireEvent.press(
            screen.getByRole('button', { name: GO_TO_WALLET })
        );

        expect(navigation.popTo).toHaveBeenCalledWith('Wallet');
        expect(navigation.goBack).not.toHaveBeenCalled();
    });

    it('does not show the success screen for a pending LDK keysend with a route', async () => {
        // TransactionsStore after an LdkNode keysend still pending at its
        // timeout, from a build that returned payment_route with the result
        await renderView({
            status: 'IN_FLIGHT',
            payment_route: {},
            payment_preimage: ''
        });

        expect(hosts('PaymentSuccessView')).toHaveLength(0);
        expect(
            screen.getByText('views.SendingLightning.inTransit')
        ).toBeOnTheScreen();
    });

    it('shows the in-transit pending animation', async () => {
        await renderView({ status: 'IN_FLIGHT' });

        expect(hosts('PendingAnimation')).toHaveLength(1);
    });

    it('shows the success screen for a completed payment', async () => {
        await renderView({
            status: 'SUCCEEDED',
            payment_route: {},
            payment_preimage: 'aa'.repeat(32)
        });

        expect(hosts('PaymentSuccessView')).toHaveLength(1);
        expect(
            screen.queryByText('views.SendingLightning.inTransit')
        ).not.toBeOnTheScreen();
    });

    it('offers Try Again, going back to the previous screen, after a failure', async () => {
        const navigation = await renderView({
            error: true,
            error_msg: 'RouteNotFound'
        });

        await fireEvent.press(screen.getByRole('button', { name: TRY_AGAIN }));

        expect(navigation.goBack).toHaveBeenCalledTimes(1);
    });

    it('disables Try Again while the node is still being checked for the payment', async () => {
        // a dispatch error is shown, but tracking still holds the send
        // guard, which would silently ignore the retry
        const navigation = await renderView({
            error: true,
            error_msg: 'connection closed',
            paymentInFlight: true
        });

        expect(
            screen.queryByRole('button', { name: TRY_AGAIN })
        ).not.toBeOnTheScreen();
        const checking = screen.getByRole('button', {
            name: 'views.SendingLightning.checkingPayment'
        });
        expect(checking).toBeDisabled();

        await fireEvent.press(checking);
        expect(navigation.goBack).not.toHaveBeenCalled();
    });
});

describe('SendingLightning tracking stopped', () => {
    const TRACKING_STOPPED = 'views.SendingLightning.trackingStopped';

    it('says tracking stopped when the outcome could not be verified', async () => {
        // what TransactionsStore holds after the tracker gives up on a
        // payment it last saw in transit
        await renderView({
            status: 'IN_FLIGHT',
            paymentOutcomeUnverified: true
        });

        expect(screen.getByText(TRACKING_STOPPED)).toBeOnTheScreen();
        expect(
            screen.queryByRole('button', { name: TRY_AGAIN })
        ).not.toBeOnTheScreen();
    });

    it('does not say so while the payment is still tracked', async () => {
        await renderView({
            status: 'IN_FLIGHT',
            paymentOutcomeUnverified: false
        });

        expect(screen.queryByText(TRACKING_STOPPED)).not.toBeOnTheScreen();
    });
});

describe('SendingLightning hardware back', () => {
    let onBack: () => boolean;

    beforeEach(() => {
        jest.spyOn(BackHandler, 'addEventListener').mockImplementation(
            (_event: any, listener: any) => {
                onBack = listener;
                return { remove: jest.fn() } as any;
            }
        );
    });

    afterEach(() => jest.restoreAllMocks());

    it('returns to the wallet while the payment is in transit', async () => {
        const navigation = await renderView({ status: 'IN_FLIGHT' });

        expect(onBack()).toBe(true);

        expect(navigation.popTo).toHaveBeenCalledWith('Wallet');
        expect(navigation.goBack).not.toHaveBeenCalled();
    });

    it('stays on the screen while the payment is still being sent', async () => {
        // otherwise back falls through to Send, which pops to the payment
        // screen and lets the user pay again before this payment resolves
        const navigation = await renderView({ loading: true });

        expect(onBack()).toBe(true);

        expect(navigation.popTo).not.toHaveBeenCalled();
        expect(navigation.goBack).not.toHaveBeenCalled();
    });

    it('leaves a failed payment to the default back behavior', async () => {
        const navigation = await renderView({
            error: true,
            error_msg: 'RouteNotFound'
        });

        expect(onBack()).toBe(false);

        expect(navigation.popTo).not.toHaveBeenCalled();
    });

    it('defers hardware back when another screen is focused above SendingLightning', async () => {
        const navigation = await renderView({ status: 'IN_FLIGHT' });
        navigation.isFocused.mockReturnValue(false);

        expect(onBack()).toBe(false);

        expect(navigation.popTo).not.toHaveBeenCalled();
        expect(navigation.goBack).not.toHaveBeenCalled();
    });
});

describe('SendingLightning payment still pending', () => {
    const STILL_PENDING = 'views.SendingLightning.stillPending';
    let onBack: () => boolean;

    beforeEach(() => {
        jest.useFakeTimers();
        jest.spyOn(BackHandler, 'addEventListener').mockImplementation(
            (_event: any, listener: any) => {
                onBack = listener;
                return { remove: jest.fn() } as any;
            }
        );
    });

    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    // the send request is open and the send guard is held, e.g. a hold
    // invoice the recipient has not settled yet
    const sending = { loading: true, paymentInFlight: true };

    it('offers a way back to the wallet once the payment has been pending a while', async () => {
        const navigation = await renderView(sending);

        expect(screen.queryByText(STILL_PENDING)).not.toBeOnTheScreen();
        expect(
            screen.queryByRole('button', { name: GO_TO_WALLET })
        ).not.toBeOnTheScreen();

        await act(async () => {
            jest.advanceTimersByTime(10000);
        });

        expect(screen.getByText(STILL_PENDING)).toBeOnTheScreen();
        await fireEvent.press(
            screen.getByRole('button', { name: GO_TO_WALLET })
        );
        expect(navigation.popTo).toHaveBeenCalledWith('Wallet');
        expect(navigation.goBack).not.toHaveBeenCalled();
    });

    it('shows the pending text and the button on an opaque panel at the bottom of the screen', async () => {
        // themeColor('background') in the ThemeUtils mock
        const BACKGROUND = '#0d1b2a';
        const opaquePanels = () =>
            screen.container.queryAll(
                (n) =>
                    typeof n.type === 'string' &&
                    StyleSheet.flatten(n.props.style)?.backgroundColor ===
                        BACKGROUND
            );

        await renderView(sending);
        expect(opaquePanels()).toHaveLength(0);

        await act(async () => {
            jest.advanceTimersByTime(10000);
        });

        expect(opaquePanels()).toHaveLength(1);
        const [panel] = opaquePanels();
        expect(StyleSheet.flatten(panel.props.style)).toMatchObject({
            position: 'absolute',
            bottom: 0,
            left: 0,
            right: 0
        });
        // the safe-area inset is padding inside the panel
        expect(panel.type).toBe('SafeAreaView');
        expect(panel.props.edges).toEqual(['bottom']);
        expect(within(panel).getByText(STILL_PENDING)).toBeOnTheScreen();
        expect(
            within(panel).getByRole('button', { name: GO_TO_WALLET })
        ).toBeOnTheScreen();
    });

    it('returns to the wallet on hardware back once the exit is offered', async () => {
        const navigation = await renderView(sending);

        expect(onBack()).toBe(true);
        expect(navigation.popTo).not.toHaveBeenCalled();

        await act(async () => {
            jest.advanceTimersByTime(10000);
        });

        expect(onBack()).toBe(true);
        expect(navigation.popTo).toHaveBeenCalledWith('Wallet');
        expect(navigation.goBack).not.toHaveBeenCalled();
    });

    it('does not offer it when no payment holds the send guard', async () => {
        await renderView({ loading: true, paymentInFlight: false });

        await act(async () => {
            jest.advanceTimersByTime(10000);
        });

        expect(screen.queryByText(STILL_PENDING)).not.toBeOnTheScreen();
        expect(
            screen.queryByRole('button', { name: GO_TO_WALLET })
        ).not.toBeOnTheScreen();
    });

    describe('when the send guard changes while the screen is open', () => {
        // TransactionsStore.paymentInFlight is observable in the app
        let store: Record<string, any>;
        const renderObserved = (state: Record<string, any>) =>
            renderView(state, {}, (plain) => (store = observable(plain)));

        const advance = (ms: number) =>
            act(async () => {
                jest.advanceTimersByTime(ms);
            });
        const setInFlight = (paymentInFlight: boolean) =>
            act(async () => {
                store.paymentInFlight = paymentInFlight;
            });

        const expectExitOffered = (offered: boolean) => {
            expect(screen.queryAllByText(STILL_PENDING)).toHaveLength(
                offered ? 1 : 0
            );
            expect(
                screen.queryAllByRole('button', { name: GO_TO_WALLET })
            ).toHaveLength(offered ? 1 : 0);
        };

        it('counts the delay from when the payment is sent, not from when the screen opens', async () => {
            // held back by the graph sync prompt, answered after 15 s
            const navigation = await renderObserved({
                loading: true,
                paymentInFlight: false
            });
            await advance(15000);
            await setInFlight(true);
            expectExitOffered(false);
            // hardware back reads the same condition as the button
            expect(onBack()).toBe(true);
            expect(navigation.popTo).not.toHaveBeenCalled();

            await advance(9999);
            expectExitOffered(false);
            expect(onBack()).toBe(true);
            expect(navigation.popTo).not.toHaveBeenCalled();

            await advance(1);
            expectExitOffered(true);
        });

        it('starts the delay again when the send guard is released and taken again', async () => {
            await renderObserved(sending);
            await advance(5000);
            await setInFlight(false);
            await setInFlight(true);

            await advance(5000);
            expectExitOffered(false);

            await advance(5000);
            expectExitOffered(true);
        });

        it('withdraws the exit when the send guard is taken again after it was offered', async () => {
            const navigation = await renderObserved(sending);
            await advance(10000);
            expectExitOffered(true);

            await setInFlight(false);
            await setInFlight(true);
            expectExitOffered(false);
            expect(onBack()).toBe(true);
            expect(navigation.popTo).not.toHaveBeenCalled();

            await advance(9999);
            expectExitOffered(false);

            await advance(1);
            expectExitOffered(true);
        });

        it('does not run the delay while no payment holds the send guard', async () => {
            await renderObserved({ loading: true, paymentInFlight: false });
            const setState = jest.spyOn(SendingLightning.prototype, 'setState');

            await advance(15000);

            expect(setState).not.toHaveBeenCalled();
        });

        it('does not update the screen after it is unmounted', async () => {
            await renderObserved(sending);
            await advance(5000);
            const setState = jest.spyOn(SendingLightning.prototype, 'setState');

            await screen.unmount();
            await advance(10000);
            await setInFlight(false);
            await setInFlight(true);
            await advance(10000);

            expect(setState).not.toHaveBeenCalled();
        });
    });
});

describe('SendingLightning recipient', () => {
    // a Lightning address looked up earlier for another invoice
    const lnurlPay = {
        paymentHash: '5e'.repeat(32),
        lightningAddress: 'alice@friends.example'
    };
    const sent = (payment_hash: string) => ({
        status: 'SUCCEEDED',
        payment_hash,
        payment_preimage: 'ab'.repeat(32)
    });
    const recipient = () =>
        screen.container.queryAll((n) => n.type === 'PaymentDetailsSheet')[0]
            .props.lightningAddress;

    it('shows the Lightning address for the invoice it was looked up for', async () => {
        await renderView(sent(lnurlPay.paymentHash), lnurlPay);

        expect(recipient()).toBe('alice@friends.example');
    });

    it('does not show the Lightning address for a different payment', async () => {
        await renderView(sent('cd'.repeat(32)), lnurlPay);

        expect(recipient()).toBeUndefined();
    });
});

describe('SendingLightning donation', () => {
    beforeEach(() => jest.clearAllMocks());

    // the screen for payment 1
    const params = {
        enableDonations: true,
        donationAmount: '25',
        paymentSequence: 1
    };

    const donationView = (
        TransactionsStore: any,
        payments: any[] = [],
        routeParams = params
    ) => (
        <SendingLightning
            {...({
                navigation: {
                    goBack: jest.fn(),
                    popTo: jest.fn(),
                    addListener: jest.fn(() => jest.fn())
                },
                route: {
                    key: 'SendingLightning',
                    name: 'SendingLightning',
                    params: routeParams
                },
                TransactionsStore,
                BalanceStore: { getCombinedBalance: jest.fn() },
                ChannelsStore: { getChannels: jest.fn() },
                PaymentsStore: {
                    getPayments: jest.fn().mockResolvedValue(payments)
                },
                ContactStore: { contacts: [] },
                LnurlPayStore: {},
                NodeInfoStore: { nodeInfo: { isMainNet: true } }
            } as any)}
        />
    );

    it('tries the donation once when it fails', async () => {
        (loadDonationLnurl as jest.Mock).mockResolvedValue('lnbc1donation');
        const TransactionsStore: any = {
            loading: false,
            error: false,
            status: null,
            lastPaymentSequence: 1,
            sendPaymentSilently: jest
                .fn()
                .mockResolvedValue({ status: 'FAILED' })
        };

        const { rerender } = await render(donationView(TransactionsStore));
        TransactionsStore.status = 'SUCCEEDED';
        await rerender(donationView(TransactionsStore));
        await waitFor(() =>
            expect(TransactionsStore.sendPaymentSilently).toHaveBeenCalled()
        );
        for (let i = 0; i < 5; i++) {
            await new Promise((r) => setImmediate(r));
        }

        expect(loadDonationLnurl).toHaveBeenCalledTimes(1);
        expect(TransactionsStore.sendPaymentSilently).toHaveBeenCalledTimes(1);
    });

    // The screen stays mounted under anything pushed on top of it, and the
    // payment status lives in the shared TransactionsStore, so a later
    // payment resets it and then sets it to SUCCEEDED again
    it('does not send the donation again on a later payment after it failed', async () => {
        (loadDonationLnurl as jest.Mock).mockResolvedValue(null);
        const TransactionsStore: any = {
            loading: false,
            error: false,
            status: null,
            lastPaymentSequence: 1,
            sendPaymentSilently: jest.fn()
        };

        const { rerender } = await render(donationView(TransactionsStore));
        TransactionsStore.status = 'SUCCEEDED';
        await rerender(donationView(TransactionsStore));
        await waitFor(() => expect(loadDonationLnurl).toHaveBeenCalledTimes(1));

        (loadDonationLnurl as jest.Mock).mockResolvedValue('lnbc1donation');
        TransactionsStore.status = null;
        await rerender(donationView(TransactionsStore));
        TransactionsStore.status = 'SUCCEEDED';
        await rerender(donationView(TransactionsStore));
        await new Promise((r) => setImmediate(r));

        expect(loadDonationLnurl).toHaveBeenCalledTimes(1);
        expect(TransactionsStore.sendPaymentSilently).not.toHaveBeenCalled();
    });

    // An earlier screen, still mounted underneath, finishes its donation
    // after the next payment has started. Its outcome is not shared with
    // the new screen, which still sends its own donation.
    it("sends the donation when an earlier screen's donation is paid during the payment", async () => {
        (loadDonationLnurl as jest.Mock).mockResolvedValue('lnbc1donation');
        let payEarlierDonation: (result: any) => void = () => {};
        const TransactionsStore: any = {
            loading: false,
            error: false,
            status: null,
            lastPaymentSequence: 1,
            sendPaymentSilently: jest
                .fn()
                .mockImplementationOnce(
                    () => new Promise((r) => (payEarlierDonation = r))
                )
                .mockResolvedValueOnce({ status: 'FAILED' })
        };

        const earlier = await render(donationView(TransactionsStore));
        TransactionsStore.status = 'SUCCEEDED';
        await earlier.rerender(donationView(TransactionsStore));
        await waitFor(() =>
            expect(TransactionsStore.sendPaymentSilently).toHaveBeenCalledTimes(
                1
            )
        );

        // the next payment is dispatched before its screen opens
        TransactionsStore.status = null;
        TransactionsStore.lastPaymentSequence = 2;
        const laterParams = { ...params, paymentSequence: 2 };
        const later = await render(
            donationView(TransactionsStore, [], laterParams)
        );
        payEarlierDonation({ status: 'SUCCEEDED', num_satoshis: 25 });
        await new Promise((r) => setImmediate(r));
        TransactionsStore.status = 'SUCCEEDED';
        await later.rerender(donationView(TransactionsStore, [], laterParams));

        await waitFor(() =>
            expect(TransactionsStore.sendPaymentSilently).toHaveBeenCalledTimes(
                2
            )
        );
        expect(loadDonationLnurl).toHaveBeenCalledTimes(2);
    });

    // Lets the payment succeed, which starts the donation, then gives a
    // retry loop a few turns to show up as extra calls
    const donate = async (
        sendPaymentSilently: jest.Mock,
        payments: any[] = []
    ) => {
        const TransactionsStore: any = {
            loading: false,
            error: false,
            status: null,
            lastPaymentSequence: 1,
            sendPaymentSilently
        };
        const { rerender } = await render(
            donationView(TransactionsStore, payments)
        );
        TransactionsStore.status = 'SUCCEEDED';
        await rerender(donationView(TransactionsStore, payments));
        await waitFor(() => expect(loadDonationLnurl).toHaveBeenCalled());
        for (let i = 0; i < 5; i++) {
            await new Promise((r) => setImmediate(r));
        }
    };

    const hostProps = (type: string) =>
        screen.container.queryAll((n) => n.type === type)[0]?.props;

    it('pays the donation once after a successful payment', async () => {
        (loadDonationLnurl as jest.Mock).mockResolvedValue('lnbc1donation');
        const sendPaymentSilently = jest
            .fn()
            .mockResolvedValue({ status: 'SUCCEEDED', num_satoshis: 25 });

        await donate(sendPaymentSilently);

        expect(loadDonationLnurl).toHaveBeenCalledTimes(1);
        expect(sendPaymentSilently).toHaveBeenCalledTimes(1);
        expect(hostProps('DonationGiftIcon').donationHandled).toBe(true);
        expect(hostProps('DonationInfoModal').amountDonated).toBe(25);
    });

    it('records the entered amount and the preimage for an NWC donation', async () => {
        (loadDonationLnurl as jest.Mock).mockResolvedValue('lnbc1donation');
        // what the NWC backend returns for a verified payment: no amount
        // fields, and the preimage under `preimage`
        const sendPaymentSilently = jest.fn().mockResolvedValue({
            status: 'SUCCEEDED',
            payment_hash: 'ab'.repeat(32),
            preimage: 'cd'.repeat(32)
        });

        await donate(sendPaymentSilently);

        expect(hostProps('DonationGiftIcon').donationHandled).toBe(true);
        expect(hostProps('DonationInfoModal')).toMatchObject({
            amountDonated: 25,
            donationPreimage: 'cd'.repeat(32)
        });
    });

    describe('donation fee', () => {
        const paid = (result: Record<string, any> = {}) =>
            jest.fn().mockResolvedValue({
                status: 'SUCCEEDED',
                num_satoshis: 25,
                ...result
            });

        it('reads the fee_msat of the latest payment', async () => {
            (loadDonationLnurl as jest.Mock).mockResolvedValue('lnbc1donation');

            await donate(paid(), [new Payment({ fee_msat: '1500' })]);

            expect(hostProps('DonationInfoModal').donationFee).toBe('1.5');
        });

        // LNbits' LndHub extension reports an outgoing fee as negative
        it('reads an LNbits negative fee_msat as positive', async () => {
            (loadDonationLnurl as jest.Mock).mockResolvedValue('lnbc1donation');

            await donate(paid(), [
                new Payment({ fee_msat: -5000, fee: -5, value: 25 })
            ]);

            expect(hostProps('DonationInfoModal').donationFee).toBe('5');
            expect(getFeePercentage).toHaveBeenCalledWith('5', 25);
        });

        // CLN lists payments newest first and PaymentsStore reverses them,
        // so payments[0] is an older payment
        it('keeps the fee from a CLN result over an older payment', async () => {
            (loadDonationLnurl as jest.Mock).mockResolvedValue('lnbc1donation');

            await donate(
                paid({ amount_msat: 25000, amount_sent_msat: 25010 }),
                [
                    new Payment({
                        amount_msat: 1000000,
                        amount_sent_msat: 1003000
                    })
                ]
            );

            expect(hostProps('DonationInfoModal').donationFee).toBe('0.01');
        });

        // NWC reports the fee only on the result: its payment list has
        // fees_paid in whole sats, not fee_msat
        it('reads the fee_msat of an NWC result', async () => {
            (loadDonationLnurl as jest.Mock).mockResolvedValue('lnbc1donation');

            await donate(
                jest.fn().mockResolvedValue({
                    status: 'SUCCEEDED',
                    payment_hash: 'ab'.repeat(32),
                    preimage: 'cd'.repeat(32),
                    fee_msat: '3500'
                }),
                [new Payment({ type: 'outgoing', amount: 25, fees_paid: 3 })]
            );

            expect(hostProps('DonationInfoModal').donationFee).toBe('3.5');
            expect(getFeePercentage).toHaveBeenCalledWith('3.5', 25);
        });

        it('shows no fee for an NWC result without one', async () => {
            (loadDonationLnurl as jest.Mock).mockResolvedValue('lnbc1donation');

            await donate(
                jest.fn().mockResolvedValue({
                    status: 'SUCCEEDED',
                    payment_hash: 'ab'.repeat(32),
                    preimage: 'cd'.repeat(32)
                }),
                [new Payment({ type: 'outgoing', amount: 25 })]
            );

            expect(hostProps('DonationInfoModal').donationFee).toBe('');
        });
    });

    it('does not report an in-flight donation as donated', async () => {
        (loadDonationLnurl as jest.Mock).mockResolvedValue('lnbc1donation');
        // what the NWC backend returns on a wallet reply timeout
        const sendPaymentSilently = jest.fn().mockResolvedValue({
            status: 'IN_FLIGHT',
            payment_hash: 'ab'.repeat(32)
        });

        await donate(sendPaymentSilently);

        expect(loadDonationLnurl).toHaveBeenCalledTimes(1);
        expect(sendPaymentSilently).toHaveBeenCalledTimes(1);
        expect(hostProps('DonationGiftIcon')).toMatchObject({
            payingDonation: false,
            donationHandled: false
        });
        expect(hostProps('DonationInfoModal').donationPreimage).toBe('');
        expect(hostProps('DonationInfoModal').amountDonated).toBeNull();
    });

    it('tries once when the donation LNURL returns no invoice', async () => {
        (loadDonationLnurl as jest.Mock).mockResolvedValue(undefined);
        const sendPaymentSilently = jest.fn();

        await donate(sendPaymentSilently);

        expect(loadDonationLnurl).toHaveBeenCalledTimes(1);
        expect(sendPaymentSilently).not.toHaveBeenCalled();
        expect(hostProps('DonationGiftIcon').payingDonation).toBe(false);
        expect(hostProps('DonationGiftIcon').donationHandled).toBe(false);
    });

    it('tries once when the donation payment returns a payment error', async () => {
        (loadDonationLnurl as jest.Mock).mockResolvedValue('lnbc1donation');
        const sendPaymentSilently = jest
            .fn()
            .mockResolvedValue({ payment_error: 'no route' });

        await donate(sendPaymentSilently);

        expect(loadDonationLnurl).toHaveBeenCalledTimes(1);
        expect(sendPaymentSilently).toHaveBeenCalledTimes(1);
        expect(hostProps('DonationGiftIcon').donationHandled).toBe(false);
    });

    describe('when a step throws', () => {
        beforeEach(() => {
            jest.spyOn(console, 'error').mockImplementation(() => {});
        });

        afterEach(() => jest.restoreAllMocks());

        it('tries once when sending the donation throws', async () => {
            (loadDonationLnurl as jest.Mock).mockResolvedValue('lnbc1donation');
            const sendPaymentSilently = jest
                .fn()
                .mockRejectedValue(new Error('timeout'));

            await donate(sendPaymentSilently);

            expect(loadDonationLnurl).toHaveBeenCalledTimes(1);
            expect(sendPaymentSilently).toHaveBeenCalledTimes(1);
            expect(hostProps('DonationGiftIcon').payingDonation).toBe(false);
        });

        it('tries once when fetching the donation invoice throws', async () => {
            (loadDonationLnurl as jest.Mock).mockRejectedValue(
                new Error('offline')
            );
            const sendPaymentSilently = jest.fn();

            await donate(sendPaymentSilently);

            expect(loadDonationLnurl).toHaveBeenCalledTimes(1);
            expect(sendPaymentSilently).not.toHaveBeenCalled();
            expect(hostProps('DonationGiftIcon').payingDonation).toBe(false);
        });
    });
});

describe('SendingLightning refreshes when the payment resolves', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (BackendUtils.supportsChannelManagement as jest.Mock).mockReturnValue(
            true
        );
    });
    afterEach(() => {
        (BackendUtils.supportsChannelManagement as jest.Mock).mockReturnValue(
            false
        );
    });

    // Opens the screen while the payment is sending, then applies `result`
    // to TransactionsStore, which runs componentDidUpdate
    const resolveWith = async (result: Record<string, any>) => {
        const TransactionsStore: any = {
            loading: true,
            error: false,
            status: null,
            lastPaymentSequence: 1,
            sendPaymentSilently: jest.fn()
        };
        const props: any = {
            navigation: {
                goBack: jest.fn(),
                popTo: jest.fn(),
                addListener: jest.fn(() => jest.fn())
            },
            route: {
                key: 'SendingLightning',
                name: 'SendingLightning',
                params: {
                    enableDonations: true,
                    donationAmount: '25',
                    paymentSequence: 1
                }
            },
            TransactionsStore,
            BalanceStore: { getCombinedBalance: jest.fn() },
            ChannelsStore: { getChannels: jest.fn() },
            PaymentsStore: { getPayments: jest.fn().mockResolvedValue([]) },
            ContactStore: { contacts: [] },
            LnurlPayStore: {},
            NodeInfoStore: { nodeInfo: { isMainNet: true } }
        };
        const { rerender } = await render(<SendingLightning {...props} />);

        Object.assign(TransactionsStore, { loading: false, ...result });
        await rerender(<SendingLightning {...props} />);
        await act(async () => {
            await new Promise((resolve) => setImmediate(resolve));
        });

        return props;
    };

    it('does not refresh or donate for a pending LDK keysend with a route', async () => {
        const props = await resolveWith({
            status: 'IN_FLIGHT',
            payment_route: {},
            payment_preimage: ''
        });

        expect(props.BalanceStore.getCombinedBalance).not.toHaveBeenCalled();
        expect(props.ChannelsStore.getChannels).not.toHaveBeenCalled();
        expect(props.PaymentsStore.getPayments).not.toHaveBeenCalled();
        expect(loadDonationLnurl).not.toHaveBeenCalled();
        expect(
            props.TransactionsStore.sendPaymentSilently
        ).not.toHaveBeenCalled();
    });

    it('refreshes and donates once for a completed payment', async () => {
        (loadDonationLnurl as jest.Mock).mockResolvedValue(null);

        const props = await resolveWith({
            status: 'SUCCEEDED',
            payment_route: {},
            payment_preimage: 'aa'.repeat(32)
        });

        expect(props.BalanceStore.getCombinedBalance).toHaveBeenCalledTimes(1);
        expect(props.ChannelsStore.getChannels).toHaveBeenCalledTimes(1);
        expect(props.PaymentsStore.getPayments).toHaveBeenCalledWith({
            maxPayments: 5,
            reversed: true
        });
        expect(loadDonationLnurl).toHaveBeenCalledTimes(1);
    });
});

describe('SendingLightning payment lookup after success', () => {
    const failedPayment = { payment_preimage: '', getAmount: 3333 };
    const settledPayment = {
        payment_preimage: 'aa'.repeat(32),
        getAmount: 1000
    };

    // Opens the screen while the payment is sending, then lets it succeed
    // with `payment_preimage`, which makes the screen look the payment up
    const amountShownFor = async (payment_preimage: string) => {
        const TransactionsStore: any = {
            loading: true,
            error: false,
            status: null
        };
        const props: any = {
            navigation: {
                goBack: jest.fn(),
                popTo: jest.fn(),
                addListener: jest.fn(() => jest.fn())
            },
            route: { key: 'SendingLightning', name: 'SendingLightning' },
            TransactionsStore,
            ContactStore: { contacts: [] },
            LnurlPayStore: {},
            NodeInfoStore: { nodeInfo: {} },
            BalanceStore: { getCombinedBalance: jest.fn() },
            PaymentsStore: {
                getPayments: jest.fn(async () => [
                    failedPayment,
                    settledPayment
                ])
            }
        };
        const { rerender } = await render(<SendingLightning {...props} />);

        Object.assign(TransactionsStore, {
            loading: false,
            status: 'SUCCEEDED',
            payment_preimage
        });
        await rerender(<SendingLightning {...props} />);
        await act(async () => {
            await new Promise((resolve) => setImmediate(resolve));
        });

        return hosts('PaymentSuccessView')[0].props.paymentAmount;
    };

    it('matches the sent payment by preimage', async () => {
        expect(await amountShownFor('aa'.repeat(32))).toBe(1000);
    });

    it('does not match an unsettled payment on an empty preimage', async () => {
        expect(await amountShownFor('')).toBeUndefined();
    });
});

describe('SendingLightning donation payment sequence', () => {
    // renders the screen PaymentRequest opens for a payment with a
    // donation, then lets the store change and re-renders
    const renderDonatingView = async (
        paymentSequence: number | null,
        transactionsState: Record<string, any>
    ) => {
        const TransactionsStore: Record<string, any> = {
            loading: true,
            error: false,
            error_msg: null,
            payment_hash: null,
            payment_preimage: null,
            payment_fee: null,
            payment_error: null,
            noteKey: null,
            paymentDuration: null,
            status: null,
            pendingPaymentData: null,
            sendPaymentSilently: jest.fn(),
            ...transactionsState
        };
        const props: any = {
            navigation: {
                goBack: jest.fn(),
                popTo: jest.fn(),
                addListener: jest.fn(() => jest.fn())
            },
            route: {
                key: 'SendingLightning',
                name: 'SendingLightning',
                params: {
                    enableDonations: true,
                    donationAmount: '5000',
                    paymentSequence
                }
            },
            TransactionsStore,
            BalanceStore: { getCombinedBalance: jest.fn() },
            ChannelsStore: { getChannels: jest.fn() },
            PaymentsStore: { getPayments: jest.fn(async () => []) },
            ContactStore: { contacts: [] },
            LnurlPayStore: {},
            NodeInfoStore: { nodeInfo: { isMainNet: true } }
        };
        await render(<SendingLightning {...props} />);
        return async (changes: Record<string, any>) => {
            Object.assign(TransactionsStore, changes);
            await screen.rerender(<SendingLightning {...props} />);
        };
    };

    beforeEach(() => {
        jest.mocked(loadDonationLnurl).mockReset();
        // stop at fetching the donation invoice
        jest.mocked(loadDonationLnurl).mockReturnValue(new Promise(() => {}));
    });

    it('donates when its own payment succeeds', async () => {
        const update = await renderDonatingView(1, {
            lastPaymentSequence: 1
        });

        await update({ loading: false, status: 'SUCCEEDED' });

        expect(loadDonationLnurl).toHaveBeenCalledWith('5000');
    });

    it('donates when its payment is sent after the graph sync prompt', async () => {
        // the store reserved sequence 2 for the held payment
        const update = await renderDonatingView(2, {
            lastPaymentSequence: 1,
            pendingPaymentData: { payment_request: 'lnbc1' }
        });

        await update({
            lastPaymentSequence: 2,
            pendingPaymentData: null,
            loading: false,
            status: 'SUCCEEDED'
        });

        expect(loadDonationLnurl).toHaveBeenCalledWith('5000');
    });

    it('does not donate for its failed payment when a later one succeeds', async () => {
        const update = await renderDonatingView(1, {
            lastPaymentSequence: 1
        });
        await update({
            loading: false,
            error: true,
            error_msg: 'FAILURE_REASON_INCORRECT_PAYMENT_DETAILS'
        });

        // a new payment request opened over this screen is paid
        await update({
            lastPaymentSequence: 2,
            error: false,
            error_msg: null,
            loading: false,
            status: 'SUCCEEDED'
        });

        expect(loadDonationLnurl).not.toHaveBeenCalled();
    });

    it('does not donate when its held payment is abandoned and a later one succeeds', async () => {
        const update = await renderDonatingView(2, {
            lastPaymentSequence: 1,
            pendingPaymentData: { payment_request: 'lnbc1' }
        });
        // the graph sync prompt is dismissed without sending
        await update({ pendingPaymentData: null });

        // another screen's payment is dispatched under its own sequence
        await update({
            lastPaymentSequence: 3,
            loading: false,
            status: 'SUCCEEDED'
        });

        expect(loadDonationLnurl).not.toHaveBeenCalled();
    });

    it('does not donate when its payment was dropped by the in-flight guard', async () => {
        // payment 1 was in flight, so sendPayment dropped this screen's
        // request and returned no sequence
        const update = await renderDonatingView(null, {
            lastPaymentSequence: 1
        });

        await update({ loading: false, status: 'SUCCEEDED' });

        expect(loadDonationLnurl).not.toHaveBeenCalled();
    });
});

describe('SendingLightning note', () => {
    beforeEach(() => jest.clearAllMocks());

    it('passes the saved note to PaymentDetailsSheet and clears it when removed', async () => {
        const listeners: Record<string, () => void> = {};
        const navigation = {
            goBack: jest.fn(),
            popTo: jest.fn(),
            addListener: jest.fn((event: string, cb: () => void) => {
                listeners[event] = cb;
                return jest.fn();
            })
        };
        const TransactionsStore: any = {
            loading: false,
            error: false,
            error_msg: null,
            payment_hash: 'aa'.repeat(32),
            payment_preimage: 'bb'.repeat(32),
            payment_fee: null,
            payment_error: null,
            noteKey: `note-${'aa'.repeat(32)}`,
            paymentDuration: null,
            status: 'SUCCEEDED'
        };

        await render(
            <SendingLightning
                {...({
                    navigation,
                    route: {
                        key: 'SendingLightning',
                        name: 'SendingLightning'
                    },
                    TransactionsStore,
                    BalanceStore: { getCombinedBalance: jest.fn() },
                    ChannelsStore: { getChannels: jest.fn() },
                    PaymentsStore: {
                        getPayments: jest.fn().mockResolvedValue([
                            {
                                payment_preimage: 'bb'.repeat(32),
                                getMemo: 'coffee'
                            }
                        ])
                    },
                    ContactStore: { contacts: [] },
                    LnurlPayStore: {},
                    NodeInfoStore: { nodeInfo: {} }
                } as any)}
            />
        );

        const detailsProps = () =>
            screen.container.queryAll(
                (n) => n.type === 'PaymentDetailsSheet'
            )[0].props;

        expect(detailsProps().note).toBeUndefined();

        (Storage.getItem as jest.Mock).mockResolvedValueOnce('dinner split');
        await act(async () => {
            listeners.focus();
        });
        await waitFor(() => expect(detailsProps().note).toBe('dinner split'));
        await waitFor(() => expect(detailsProps().memo).toBe('coffee'));

        (Storage.getItem as jest.Mock).mockResolvedValueOnce(null);
        await act(async () => {
            listeners.focus();
        });
        await waitFor(() => expect(detailsProps().note).toBeUndefined());
        expect(detailsProps().memo).toBe('coffee');
    });

    it('ignores a stale focus read that resolves after a newer clear', async () => {
        const listeners: Record<string, () => void> = {};
        const navigation = {
            goBack: jest.fn(),
            popTo: jest.fn(),
            addListener: jest.fn((event: string, cb: () => void) => {
                listeners[event] = cb;
                return jest.fn();
            })
        };
        const TransactionsStore: any = {
            loading: false,
            error: false,
            error_msg: null,
            payment_hash: 'aa'.repeat(32),
            payment_preimage: 'bb'.repeat(32),
            payment_fee: null,
            payment_error: null,
            noteKey: `note-${'aa'.repeat(32)}`,
            paymentDuration: null,
            status: 'SUCCEEDED'
        };

        await render(
            <SendingLightning
                {...({
                    navigation,
                    route: {
                        key: 'SendingLightning',
                        name: 'SendingLightning'
                    },
                    TransactionsStore,
                    BalanceStore: { getCombinedBalance: jest.fn() },
                    ChannelsStore: { getChannels: jest.fn() },
                    PaymentsStore: {
                        getPayments: jest.fn().mockResolvedValue([])
                    },
                    ContactStore: { contacts: [] },
                    LnurlPayStore: {},
                    NodeInfoStore: { nodeInfo: {} }
                } as any)}
            />
        );

        let resolveStale!: (value: any) => void;
        const staleRead = new Promise((resolve) => {
            resolveStale = resolve;
        });
        (Storage.getItem as jest.Mock)
            .mockReturnValueOnce(staleRead)
            .mockResolvedValueOnce(null);

        await act(async () => {
            listeners.focus();
            listeners.focus();
        });

        await act(async () => {
            resolveStale('removed note');
            await Promise.resolve();
        });

        const detailsProps = screen.container.queryAll(
            (n) => n.type === 'PaymentDetailsSheet'
        )[0].props;
        expect(detailsProps.note).toBeUndefined();
    });

    it('clears the note on a rejected focus read, and ignores a stale rejection', async () => {
        const errorSpy = jest
            .spyOn(console, 'error')
            .mockImplementation(() => {});
        const listeners: Record<string, () => void> = {};
        const navigation = {
            goBack: jest.fn(),
            popTo: jest.fn(),
            addListener: jest.fn((event: string, cb: () => void) => {
                listeners[event] = cb;
                return jest.fn();
            })
        };
        const TransactionsStore: any = {
            loading: false,
            error: false,
            error_msg: null,
            payment_hash: 'aa'.repeat(32),
            payment_preimage: 'bb'.repeat(32),
            payment_fee: null,
            payment_error: null,
            noteKey: `note-${'aa'.repeat(32)}`,
            paymentDuration: null,
            status: 'SUCCEEDED'
        };

        await render(
            <SendingLightning
                {...({
                    navigation,
                    route: {
                        key: 'SendingLightning',
                        name: 'SendingLightning'
                    },
                    TransactionsStore,
                    BalanceStore: { getCombinedBalance: jest.fn() },
                    ChannelsStore: { getChannels: jest.fn() },
                    PaymentsStore: {
                        getPayments: jest.fn().mockResolvedValue([])
                    },
                    ContactStore: { contacts: [] },
                    LnurlPayStore: {},
                    NodeInfoStore: { nodeInfo: {} }
                } as any)}
            />
        );

        const detailsProps = () =>
            screen.container.queryAll(
                (n) => n.type === 'PaymentDetailsSheet'
            )[0].props;

        (Storage.getItem as jest.Mock).mockResolvedValueOnce('saved note');
        await act(async () => {
            listeners.focus();
        });
        await waitFor(() => expect(detailsProps().note).toBe('saved note'));

        (Storage.getItem as jest.Mock).mockRejectedValueOnce(
            new Error('storage failure')
        );
        await act(async () => {
            listeners.focus();
        });
        await waitFor(() => expect(detailsProps().note).toBeUndefined());

        let rejectStale!: (err: Error) => void;
        const staleRead = new Promise((_, reject) => {
            rejectStale = reject;
        });
        (Storage.getItem as jest.Mock)
            .mockReturnValueOnce(staleRead)
            .mockResolvedValueOnce('fresh note');

        await act(async () => {
            listeners.focus();
            listeners.focus();
        });
        await waitFor(() => expect(detailsProps().note).toBe('fresh note'));

        await act(async () => {
            rejectStale(new Error('late failure'));
            await Promise.resolve();
        });
        expect(detailsProps().note).toBe('fresh note');
        errorSpy.mockRestore();
    });
});

describe('SendingLightning troubleshooting and routing hints', () => {
    const TROUBLESHOOTING = 'views.Settings.EmbeddedNode.Troubleshooting.title';
    const ROUTING_HINT = 'views.SendingLightning.resetRoutingProfileHint';

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('offers Troubleshooting when a local wallet payment is in transit', async () => {
        jest.spyOn(BackendUtils, 'isLocalWallet').mockReturnValue(true);
        const navigation = {
            goBack: jest.fn(),
            popTo: jest.fn(),
            navigate: jest.fn(),
            isFocused: jest.fn(() => true),
            addListener: jest.fn(() => jest.fn())
        };
        await render(
            <SendingLightning
                {...({
                    navigation,
                    route: {
                        key: 'SendingLightning',
                        name: 'SendingLightning'
                    },
                    TransactionsStore: {
                        loading: false,
                        error: false,
                        error_msg: null,
                        payment_hash: null,
                        payment_preimage: null,
                        payment_fee: null,
                        payment_error: null,
                        noteKey: null,
                        paymentDuration: null,
                        status: 'IN_FLIGHT'
                    },
                    ContactStore: { contacts: [] },
                    LnurlPayStore: {},
                    NodeInfoStore: { nodeInfo: {} }
                } as any)}
            />
        );

        expect(
            screen.queryByRole('button', { name: TRY_AGAIN })
        ).not.toBeOnTheScreen();
        await fireEvent.press(
            screen.getByRole('button', { name: TROUBLESHOOTING })
        );
        expect(navigation.navigate).toHaveBeenCalledWith(
            'EmbeddedNodeTroubleshooting'
        );
    });

    it('offers Troubleshooting when local wallet payment outcome is unverified', async () => {
        jest.spyOn(BackendUtils, 'isLocalWallet').mockReturnValue(true);
        await renderView({
            status: 'IN_FLIGHT',
            paymentOutcomeUnverified: true
        });

        expect(
            screen.getByRole('button', { name: TROUBLESHOOTING })
        ).toBeOnTheScreen();
    });

    it('does not offer Troubleshooting on a succeeded local wallet payment', async () => {
        jest.spyOn(BackendUtils, 'isLocalWallet').mockReturnValue(true);
        await renderView({
            status: 'SUCCEEDED',
            payment_route: {},
            payment_preimage: 'aa'.repeat(32)
        });

        expect(
            screen.queryByRole('button', { name: TROUBLESHOOTING })
        ).not.toBeOnTheScreen();
    });

    it('does not offer Troubleshooting on a remote wallet in-transit payment', async () => {
        jest.spyOn(BackendUtils, 'isLocalWallet').mockReturnValue(false);
        await renderView({ status: 'IN_FLIGHT' });

        expect(
            screen.queryByRole('button', { name: TROUBLESHOOTING })
        ).not.toBeOnTheScreen();
    });

    it.each([
        'FAILURE_REASON_NO_ROUTE',
        'error.failureReasonNoRoute',
        'FAILURE_REASON_TIMEOUT',
        'error.failureReasonTimeout'
    ])(
        'shows the routing profile hint on embedded LND for %s',
        async (payment_error) => {
            jest.spyOn(BackendUtils, 'isLocalWallet').mockReturnValue(true);
            jest.spyOn(BackendUtils, 'isLNDBased').mockReturnValue(true);
            await renderView({ error: true, payment_error });

            expect(screen.getByText(ROUTING_HINT)).toBeOnTheScreen();
        }
    );

    it('hides the routing profile hint on LDK Node and non-routing errors', async () => {
        jest.spyOn(BackendUtils, 'isLocalWallet').mockReturnValue(true);
        jest.spyOn(BackendUtils, 'isLNDBased').mockReturnValue(false);
        await renderView({
            error: true,
            payment_error: 'FAILURE_REASON_NO_ROUTE'
        });
        expect(screen.queryByText(ROUTING_HINT)).not.toBeOnTheScreen();

        jest.spyOn(BackendUtils, 'isLNDBased').mockReturnValue(true);
        await renderView({
            error: true,
            payment_error: 'FAILURE_REASON_INCORRECT_PAYMENT_DETAILS'
        });
        expect(screen.queryByText(ROUTING_HINT)).not.toBeOnTheScreen();
    });
});
