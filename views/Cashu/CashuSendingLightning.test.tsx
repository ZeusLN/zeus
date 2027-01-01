jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('react-native-safe-area-context', () => ({
    SafeAreaView: 'SafeAreaView'
}));
jest.mock('../../utils/DonationUtils', () => ({
    loadDonationLnurl: jest.fn()
}));
jest.mock('../../utils/SchedulingUtils', () => ({
    runWhenIdle: (task: () => void) => {
        task();
        return () => {};
    }
}));
jest.mock('../LnurlPay/Success', () => 'LnurlPaySuccess');
jest.mock('../../components/Button', () => 'Button');
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../components/layout/Row', () => ({ Row: 'Row' }));
jest.mock('../../components/PaymentSuccessView', () => 'PaymentSuccessView');
jest.mock('../../components/PaymentErrorView', () => 'PaymentErrorView');
jest.mock('../../components/PendingAnimation', () => 'PendingAnimation');
jest.mock('../../components/DonationInfoModal', () => 'DonationInfoModal');
jest.mock('../../components/SendingLoadingView', () => 'SendingLoadingView');
jest.mock('../../components/DonationGiftIcon', () => 'DonationGiftIcon');
jest.mock('../../components/PaymentDetailsSheet', () => 'PaymentDetailsSheet');
jest.mock('../../components/sendingStyles', () => ({
    sendingStyles: { content: {}, buttons: {} }
}));
jest.mock('../../stores/CashuStore', () => ({}));
jest.mock('../../stores/ContactStore', () => ({}));
jest.mock('../../stores/LnurlPayStore', () => ({}));
jest.mock('../../stores/NodeInfoStore', () => ({}));
jest.mock('../../utils/ContactUtils', () => ({
    __esModule: true,
    default: { findContactByLightningAddress: () => undefined }
}));
jest.mock('../../utils/LocaleUtils');
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));
jest.mock('../../utils/UrlUtils', () => ({ __esModule: true, default: {} }));
jest.mock('../../storage', () => ({
    getItem: jest.fn().mockResolvedValue('')
}));
jest.mock('../../assets/images/SVG/wordmark-black.svg', () => 'Wordmark');

import * as React from 'react';
import { BackHandler } from 'react-native';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import { loadDonationLnurl } from '../../utils/DonationUtils';
import Storage from '../../storage';
import CashuSendingLightning from './CashuSendingLightning';

const REVIEWED = 'lnbc1reviewed';

// the plan CashuPaymentRequest quoted for the invoice it showed
const makePlan = (paymentRequest: string, payReq: object = {}): any => ({
    paymentRequest,
    payReq: {
        payment_hash: 'ab'.repeat(32),
        getRequestAmount: 21,
        getMemo: 'coffee',
        ...payReq
    },
    meltQuote: { quote: `quote-${paymentRequest}` },
    meltQuotes: [],
    plannerSkips: [],
    feeEstimate: 1,
    mintBalance: 5000,
    amount: 21
});

// what the store held before getPayReq stopped keeping its result: none
// of it may reach the screen or the payment
const decoys = {
    paymentRequest: 'lnbc1decoy',
    payReq: {
        payment_hash: 'de'.repeat(32),
        getRequestAmount: 999,
        getMemo: 'decoy memo'
    },
    meltQuote: { quote: 'decoy-quote' },
    meltQuotes: [{ mintUrl: 'https://decoy.mint', quote: 'decoy-quote' }],
    feeEstimate: 4242,
    payReqMintBalance: 1,
    payReqAmount: 999
};

const navigation = {
    addListener: jest.fn(() => () => {}),
    navigate: jest.fn(),
    popTo: jest.fn()
} as any;

// what payLnInvoiceFromEcash returns for a paid invoice
const PAID = { payment_preimage: 'ab'.repeat(32), amount: 100 };

const buildCashuStore = (fields: object = {}): any => ({
    ...decoys,
    resetPaymentState: jest.fn(),
    getPayReq: jest.fn(async (paymentRequest: string) =>
        makePlan(paymentRequest)
    ),
    payLnInvoiceFromEcash: jest.fn().mockResolvedValue(undefined),
    paymentSuccess: false,
    paymentError: false,
    loading: false,
    ...fields
});

const view = (cashuStore: any, params: any, LnurlPayStore: any = {}) => (
    <CashuSendingLightning
        navigation={navigation}
        route={{ params } as any}
        CashuStore={cashuStore}
        ContactStore={{ contacts: [] } as any}
        LnurlPayStore={LnurlPayStore}
    />
);

const hostProps = (type: string) =>
    screen.container.queryAll((n) => n.type === type)[0]?.props;

describe('CashuSendingLightning recipient', () => {
    // a Lightning address looked up earlier for another invoice
    const lnurlPay = {
        paymentHash: '5e'.repeat(32),
        lightningAddress: 'alice@friends.example'
    };

    const renderPaid = (planHash: string, storeHash: string) =>
        render(
            view(
                buildCashuStore({
                    paymentSuccess: true,
                    paymentPreimage: 'ab'.repeat(32),
                    payReq: { ...decoys.payReq, payment_hash: storeHash }
                }),
                {
                    paymentPlan: makePlan(REVIEWED, {
                        payment_hash: planHash
                    })
                },
                lnurlPay
            )
        );

    it('shows the Lightning address for the invoice it was looked up for', async () => {
        await renderPaid(lnurlPay.paymentHash, 'cd'.repeat(32));

        expect(hostProps('PaymentDetailsSheet').lightningAddress).toBe(
            'alice@friends.example'
        );
    });

    it('does not show the Lightning address for a different payment', async () => {
        // the store still holds the invoice the address was looked up for
        await renderPaid('cd'.repeat(32), lnurlPay.paymentHash);

        expect(
            hostProps('PaymentDetailsSheet').lightningAddress
        ).toBeUndefined();
    });
});

describe('CashuSendingLightning shows the plan it was handed', () => {
    const renderPaid = (params: object) =>
        render(
            view(
                buildCashuStore({
                    paymentSuccess: true,
                    paymentPreimage: 'ab'.repeat(32)
                }),
                params
            )
        );

    it('shows the amount, memo and payment hash of the plan', async () => {
        await renderPaid({ paymentPlan: makePlan(REVIEWED) });

        expect(hostProps('PaymentSuccessView').paymentAmount).toBe(21);
        expect(hostProps('PaymentDetailsSheet')).toMatchObject({
            paymentAmount: 21,
            memo: 'coffee',
            paymentHash: 'ab'.repeat(32)
        });
    });

    it('shows the amount from the route params over the plan amount', async () => {
        await renderPaid({
            paymentAmount: '100',
            paymentPlan: makePlan(REVIEWED)
        });

        expect(hostProps('PaymentSuccessView').paymentAmount).toBe(100);
    });

    it('shows no invoice details without a plan', async () => {
        await renderPaid({ paymentAmount: '100' });

        expect(hostProps('PaymentDetailsSheet')).toMatchObject({
            paymentAmount: 100,
            memo: undefined,
            paymentHash: undefined
        });
    });
});

describe('CashuSendingLightning', () => {
    beforeEach(() => jest.clearAllMocks());

    it('pays the plan reviewed on the previous screen', async () => {
        const cashuStore = buildCashuStore();
        const paymentPlan = makePlan(REVIEWED);

        await render(view(cashuStore, { paymentAmount: '100', paymentPlan }));

        expect(cashuStore.payLnInvoiceFromEcash).toHaveBeenCalledTimes(1);
        expect(cashuStore.payLnInvoiceFromEcash).toHaveBeenCalledWith({
            amount: '100',
            plan: paymentPlan
        });
        expect(cashuStore.payLnInvoiceFromEcash.mock.calls[0][0].plan).toBe(
            paymentPlan
        );
        // the screen pays what it was handed and quotes nothing itself
        expect(cashuStore.getPayReq).not.toHaveBeenCalled();
    });

    it('hands the store no plan when it was opened without one', async () => {
        const cashuStore = buildCashuStore();

        await render(view(cashuStore, { paymentAmount: '100' }));

        // payLnInvoiceFromEcash pays nothing without a plan
        expect(cashuStore.payLnInvoiceFromEcash).toHaveBeenCalledTimes(1);
        expect(cashuStore.payLnInvoiceFromEcash).toHaveBeenCalledWith({
            amount: '100',
            plan: undefined
        });
        expect(cashuStore.getPayReq).not.toHaveBeenCalled();
    });

    it('quotes the donation invoice it loaded and pays that plan as a donation', async () => {
        (loadDonationLnurl as jest.Mock).mockResolvedValue('lnbc1donation');
        const cashuStore = buildCashuStore();
        const params = {
            paymentAmount: '100',
            paymentPlan: makePlan(REVIEWED),
            donationAmount: '5'
        };

        cashuStore.payLnInvoiceFromEcash.mockResolvedValueOnce(PAID);

        const { rerender } = await render(view(cashuStore, params));
        cashuStore.paymentSuccess = true;
        await rerender(view(cashuStore, params));

        await waitFor(() =>
            expect(cashuStore.payLnInvoiceFromEcash).toHaveBeenCalledTimes(2)
        );
        expect(cashuStore.getPayReq.mock.calls).toEqual([['lnbc1donation']]);
        const donationPlan = await cashuStore.getPayReq.mock.results[0].value;
        expect(cashuStore.payLnInvoiceFromEcash).toHaveBeenLastCalledWith({
            amount: '5',
            plan: donationPlan,
            isDonationPayment: true
        });
        const { plan } = cashuStore.payLnInvoiceFromEcash.mock.calls[1][0];
        expect(plan).toBe(donationPlan);
        expect(plan).not.toBe(params.paymentPlan);
    });

    it('sends no donation without a donation amount', async () => {
        (loadDonationLnurl as jest.Mock).mockResolvedValue('lnbc1donation');
        const cashuStore = buildCashuStore();
        const params = {
            paymentAmount: '100',
            paymentPlan: makePlan(REVIEWED)
        };

        cashuStore.payLnInvoiceFromEcash.mockResolvedValueOnce(PAID);

        const { rerender } = await render(view(cashuStore, params));
        cashuStore.paymentSuccess = true;
        await rerender(view(cashuStore, params));
        await new Promise((r) => setImmediate(r));

        expect(loadDonationLnurl).not.toHaveBeenCalled();
        expect(cashuStore.getPayReq).not.toHaveBeenCalled();
        expect(cashuStore.payLnInvoiceFromEcash).toHaveBeenCalledTimes(1);
    });

    // The screen stays mounted under anything pushed on top of it (Add a
    // note, then a payment opened from a link). paymentSuccess is shared by
    // every payment, so a later one flips it back to false and then true.
    const laterPaymentSucceeds = async (
        cashuStore: any,
        rerender: (el: React.ReactElement) => Promise<void> | void,
        params: any
    ) => {
        cashuStore.paymentSuccess = false;
        await rerender(view(cashuStore, params));
        cashuStore.paymentSuccess = true;
        await rerender(view(cashuStore, params));
    };

    const donationParams = {
        paymentAmount: '100',
        paymentPlan: makePlan(REVIEWED),
        donationAmount: '25'
    };

    it('does not send the donation again on a later payment when its invoice could not be fetched', async () => {
        (loadDonationLnurl as jest.Mock).mockResolvedValue(null);
        const cashuStore = buildCashuStore();
        cashuStore.payLnInvoiceFromEcash.mockResolvedValueOnce(PAID);

        const { rerender } = await render(view(cashuStore, donationParams));
        cashuStore.paymentSuccess = true;
        await rerender(view(cashuStore, donationParams));
        await waitFor(() => expect(loadDonationLnurl).toHaveBeenCalledTimes(1));

        (loadDonationLnurl as jest.Mock).mockResolvedValue('lnbc1donation');
        await laterPaymentSucceeds(cashuStore, rerender, donationParams);
        await new Promise((r) => setImmediate(r));

        expect(loadDonationLnurl).toHaveBeenCalledTimes(1);
        expect(cashuStore.getPayReq).not.toHaveBeenCalled();
    });

    it('does not send the donation again on a later payment when it was not paid', async () => {
        (loadDonationLnurl as jest.Mock).mockResolvedValue('lnbc1donation');
        const cashuStore = buildCashuStore();
        cashuStore.payLnInvoiceFromEcash.mockResolvedValueOnce(PAID);

        const { rerender } = await render(view(cashuStore, donationParams));
        cashuStore.paymentSuccess = true;
        await rerender(view(cashuStore, donationParams));
        await waitFor(() =>
            expect(cashuStore.payLnInvoiceFromEcash).toHaveBeenCalledTimes(2)
        );

        await laterPaymentSucceeds(cashuStore, rerender, donationParams);
        await new Promise((r) => setImmediate(r));

        // the payment and one donation attempt
        expect(cashuStore.payLnInvoiceFromEcash).toHaveBeenCalledTimes(2);
        expect(loadDonationLnurl).toHaveBeenCalledTimes(1);
    });

    const flush = () => new Promise((r) => setImmediate(r));

    const deferred = () => {
        let resolve: (value: any) => void = () => {};
        const promise = new Promise((r) => (resolve = r));
        return { promise, resolve };
    };

    it('does not donate when its payment failed and paymentSuccess later turns true', async () => {
        (loadDonationLnurl as jest.Mock).mockResolvedValue('lnbc1donation');
        const cashuStore = buildCashuStore();

        const { rerender } = await render(view(cashuStore, donationParams));
        await flush();
        // an NWC payment sets the shared flag after this one failed
        cashuStore.paymentSuccess = true;
        await rerender(view(cashuStore, donationParams));
        await flush();

        expect(loadDonationLnurl).not.toHaveBeenCalled();
        expect(cashuStore.payLnInvoiceFromEcash).toHaveBeenCalledTimes(1);
    });

    it('does not donate when an NWC payment succeeds while its own is in flight', async () => {
        (loadDonationLnurl as jest.Mock).mockResolvedValue('lnbc1donation');
        const cashuStore = buildCashuStore();
        const ownPayment = deferred();
        cashuStore.payLnInvoiceFromEcash.mockReturnValueOnce(
            ownPayment.promise
        );

        const { rerender } = await render(view(cashuStore, donationParams));
        cashuStore.paymentSuccess = true;
        await rerender(view(cashuStore, donationParams));
        await flush();

        expect(loadDonationLnurl).not.toHaveBeenCalled();

        ownPayment.resolve(undefined);
        await flush();

        expect(loadDonationLnurl).not.toHaveBeenCalled();
        expect(cashuStore.payLnInvoiceFromEcash).toHaveBeenCalledTimes(1);
    });

    it('donates once after its own payment succeeds', async () => {
        (loadDonationLnurl as jest.Mock).mockResolvedValue('lnbc1donation');
        const cashuStore = buildCashuStore();
        const ownPayment = deferred();
        cashuStore.payLnInvoiceFromEcash.mockReturnValueOnce(
            ownPayment.promise
        );

        const { rerender } = await render(view(cashuStore, donationParams));
        cashuStore.paymentSuccess = true;
        await rerender(view(cashuStore, donationParams));
        ownPayment.resolve(PAID);

        await waitFor(() =>
            expect(cashuStore.payLnInvoiceFromEcash).toHaveBeenCalledTimes(2)
        );
        const donationPlan = await cashuStore.getPayReq.mock.results[0].value;
        expect(cashuStore.getPayReq.mock.calls).toEqual([['lnbc1donation']]);
        expect(cashuStore.payLnInvoiceFromEcash).toHaveBeenLastCalledWith({
            amount: '25',
            plan: donationPlan,
            isDonationPayment: true
        });

        await laterPaymentSucceeds(cashuStore, rerender, donationParams);
        await flush();

        expect(loadDonationLnurl).toHaveBeenCalledTimes(1);
        expect(cashuStore.payLnInvoiceFromEcash).toHaveBeenCalledTimes(2);
    });

    it('does not donate when the screen is gone before its payment succeeds', async () => {
        (loadDonationLnurl as jest.Mock).mockResolvedValue('lnbc1donation');
        const cashuStore = buildCashuStore();
        const ownPayment = deferred();
        cashuStore.payLnInvoiceFromEcash.mockReturnValueOnce(
            ownPayment.promise
        );

        const { unmount } = await render(view(cashuStore, donationParams));
        await unmount();
        ownPayment.resolve(PAID);
        await flush();

        expect(loadDonationLnurl).not.toHaveBeenCalled();
    });
});

describe('CashuSendingLightning payment details after a donation', () => {
    beforeEach(() => jest.clearAllMocks());

    const mainHash = '11'.repeat(32);
    const params = {
        paymentAmount: '100',
        paymentPlan: makePlan(REVIEWED, {
            payment_hash: mainHash,
            getMemo: 'coffee',
            getRequestAmount: 100
        }),
        donationAmount: '5'
    };
    const donationPlan = makePlan('lnbc1donation', {
        payment_hash: '22'.repeat(32),
        getMemo: 'ZEUS donation',
        getRequestAmount: 5
    });
    const lnurlPayStore = {
        paymentHash: mainHash,
        lightningAddress: 'alice@friends.example',
        successAction: { tag: 'message', message: 'thanks' },
        domain: 'friends.example'
    };

    const successAction = () =>
        screen.container.queryAll((n) => n.type === 'LnurlPaySuccess');

    // the donation is quoted and paid with a plan of its own, so the
    // details stay those of the plan in the route params
    it.each([
        ['paid', { amount: 5, payment_preimage: 'cd'.repeat(32) }],
        ['not paid', undefined]
    ])(
        'keeps the paid invoice details when the donation is %s',
        async (_, donationPayment) => {
            (loadDonationLnurl as jest.Mock).mockResolvedValue('lnbc1donation');
            const cashuStore = buildCashuStore({
                paymentPreimage: 'ab'.repeat(32),
                getPayReq: jest.fn(async () => donationPlan),
                // the donation starts from this screen's own paid result
                payLnInvoiceFromEcash: jest.fn(
                    async ({ isDonationPayment }: any) =>
                        isDonationPayment ? donationPayment : PAID
                )
            });

            const { rerender } = await render(
                view(cashuStore, params, lnurlPayStore)
            );
            cashuStore.paymentSuccess = true;
            await rerender(view(cashuStore, params, lnurlPayStore));
            await waitFor(() =>
                expect(cashuStore.payLnInvoiceFromEcash).toHaveBeenCalledTimes(
                    2
                )
            );
            await waitFor(() =>
                expect(
                    screen.container.queryAll(
                        (n) =>
                            n.type === 'DonationGiftIcon' &&
                            !n.props.payingDonation
                    )
                ).toHaveLength(1)
            );

            expect(cashuStore.payLnInvoiceFromEcash.mock.calls[1][0].plan).toBe(
                donationPlan
            );
            expect(hostProps('PaymentDetailsSheet')).toMatchObject({
                paymentHash: mainHash,
                memo: 'coffee',
                lightningAddress: 'alice@friends.example'
            });
            expect(successAction()).toHaveLength(1);
        }
    );
});

describe('CashuSendingLightning in-flight melt', () => {
    beforeEach(() => jest.clearAllMocks());
    afterEach(() => jest.restoreAllMocks());

    const inFlightMsg =
        'The mint has not settled this payment yet. It is in flight';

    // what payLnInvoiceFromEcash leaves in the store when it throws for a
    // melt the mint took but has not settled
    const inFlightPayment = (bolt11?: string) => ({
        bolt11,
        isInTransit: true
    });

    const inFlightMelt = {
        paymentError: true,
        paymentErrorMsg: inFlightMsg,
        inFlightPayment: inFlightPayment(REVIEWED)
    };

    const reviewedParams = {
        paymentAmount: '100',
        paymentPlan: makePlan(REVIEWED)
    };

    const renderSettled = async (
        store: any,
        params: any = reviewedParams,
        lnurlPayStore: any = {}
    ) => {
        const cashuStore: any = { ...buildCashuStore(), ...store };
        await render(view(cashuStore, params, lnurlPayStore));
    };

    const ofType = (type: string) =>
        screen.container.queryAll((n) => n.type === type);

    it('shows an in-flight melt as pending, not as an error', async () => {
        await renderSettled(inFlightMelt);

        expect(ofType('PendingAnimation')).toHaveLength(1);
        expect(ofType('Wordmark')).toHaveLength(1);
        expect(ofType('PaymentErrorView')).toHaveLength(0);
        expect(ofType('PaymentSuccessView')).toHaveLength(0);
        expect(ofType('SendingLoadingView')).toHaveLength(0);
    });

    it('still shows a failed melt as an error', async () => {
        await renderSettled({
            paymentError: true,
            paymentErrorMsg: 'Error paying invoice'
        });

        expect(ofType('PaymentErrorView')).toHaveLength(1);
        expect(ofType('PendingAnimation')).toHaveLength(0);
    });

    it('shows an error when the in-flight payment is for another invoice', async () => {
        await renderSettled({
            paymentError: true,
            paymentErrorMsg: 'Error paying invoice',
            inFlightPayment: inFlightPayment('lnbc1nwc')
        });

        expect(ofType('PaymentErrorView')).toHaveLength(1);
        expect(ofType('PendingAnimation')).toHaveLength(0);
    });

    it('shows a paid melt as a success even with a matching in-flight payment', async () => {
        await renderSettled({
            paymentSuccess: true,
            paymentError: false,
            inFlightPayment: inFlightPayment(REVIEWED)
        });

        expect(ofType('PaymentSuccessView')).toHaveLength(1);
        expect(ofType('PendingAnimation')).toHaveLength(0);
        expect(ofType('PaymentErrorView')).toHaveLength(0);
    });

    it('shows an error when neither the screen nor the in-flight payment has an invoice', async () => {
        await renderSettled(
            {
                paymentError: true,
                paymentErrorMsg: 'Error paying invoice',
                inFlightPayment: inFlightPayment()
            },
            { paymentAmount: '100' }
        );

        expect(ofType('PaymentErrorView')).toHaveLength(1);
        expect(ofType('PendingAnimation')).toHaveLength(0);
    });

    it('does not show the LNURL success action for an in-flight melt', async () => {
        // the hash matches the plan, so only the pending state hides it
        await renderSettled(inFlightMelt, reviewedParams, {
            paymentHash: 'ab'.repeat(32),
            successAction: { tag: 'message', message: 'thanks' }
        });

        expect(ofType('PendingAnimation')).toHaveLength(1);
        expect(ofType('LnurlPaySuccess')).toHaveLength(0);
    });

    // captures the screen's hardwareBackPress listener
    const captureBackPress = () => {
        let onBack: (() => boolean) | undefined;
        jest.spyOn(BackHandler, 'addEventListener').mockImplementation(
            (_event: any, listener: any) => {
                onBack = listener;
                return { remove: jest.fn() } as any;
            }
        );
        return () => onBack?.();
    };

    it('goes to the wallet on hardware back for an in-flight melt', async () => {
        const pressBack = captureBackPress();
        await renderSettled(inFlightMelt);

        expect(pressBack()).toBe(true);
        expect(navigation.popTo).toHaveBeenCalledWith('Wallet');
    });

    it('lets a failed melt go back to the review on hardware back', async () => {
        const pressBack = captureBackPress();
        await renderSettled({
            paymentError: true,
            paymentErrorMsg: 'Error paying invoice'
        });

        expect(pressBack()).toBe(false);
        expect(navigation.popTo).not.toHaveBeenCalled();
    });
});

describe('CashuSendingLightning note', () => {
    beforeEach(() => jest.clearAllMocks());

    it('passes the saved note separately from the invoice memo', async () => {
        const listeners: Record<string, () => void> = {};
        const nav: any = {
            addListener: jest.fn((event: string, cb: () => void) => {
                listeners[event] = cb;
                return jest.fn();
            })
        };
        const plan = makePlan(REVIEWED);
        const cashuStore: any = {
            loading: false,
            paymentSuccess: true,
            paymentError: false,
            paymentPreimage: 'cd'.repeat(32),
            noteKey: `note-${plan.payReq.payment_hash}`,
            resetPaymentState: jest.fn(),
            payLnInvoiceFromEcash: jest.fn().mockResolvedValue(undefined)
        };

        await render(
            <CashuSendingLightning
                navigation={nav}
                route={
                    {
                        params: {
                            paymentAmount: '21',
                            paymentPlan: plan
                        }
                    } as any
                }
                CashuStore={cashuStore}
                ContactStore={{ contacts: [] } as any}
                LnurlPayStore={{} as any}
            />
        );

        const detailsProps = () =>
            screen.container.queryAll(
                (n) => n.type === 'PaymentDetailsSheet'
            )[0].props;

        (Storage.getItem as jest.Mock).mockResolvedValueOnce('for Alice');
        await act(async () => {
            listeners.focus();
        });
        await waitFor(() => expect(detailsProps().note).toBe('for Alice'));
        expect(detailsProps().memo).toBe('coffee');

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
        await waitFor(() => expect(detailsProps().note).toBeUndefined());

        await act(async () => {
            resolveStale('for Alice');
            await Promise.resolve();
        });
        expect(detailsProps().note).toBeUndefined();

        const errorSpy = jest
            .spyOn(console, 'error')
            .mockImplementation(() => {});
        (Storage.getItem as jest.Mock).mockResolvedValueOnce('for Alice');
        await act(async () => {
            listeners.focus();
        });
        await waitFor(() => expect(detailsProps().note).toBe('for Alice'));

        (Storage.getItem as jest.Mock).mockRejectedValueOnce(
            new Error('storage failure')
        );
        await act(async () => {
            listeners.focus();
        });
        await waitFor(() => expect(detailsProps().note).toBeUndefined());

        let rejectStale!: (err: Error) => void;
        const staleRejection = new Promise((_, reject) => {
            rejectStale = reject;
        });
        (Storage.getItem as jest.Mock)
            .mockReturnValueOnce(staleRejection)
            .mockResolvedValueOnce('for Bob');

        await act(async () => {
            listeners.focus();
            listeners.focus();
        });
        await waitFor(() => expect(detailsProps().note).toBe('for Bob'));

        await act(async () => {
            rejectStale(new Error('late failure'));
            await Promise.resolve();
        });
        expect(detailsProps().note).toBe('for Bob');
        errorSpy.mockRestore();
    });
});
