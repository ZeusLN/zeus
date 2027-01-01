jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../../utils/NFCUtils', () => ({ payViaNfcTap: jest.fn() }));
jest.mock('../../utils/LocaleUtils');
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`
}));
jest.mock('../../components/Amount', () => 'Amount');
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/KeyValue', () => 'KeyValue');
jest.mock('../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress, disabled }: any) => (
        <Pressable role="button" onPress={onPress} disabled={disabled}>
            <Text>{title}</Text>
        </Pressable>
    );
});
jest.mock('../../components/SuccessErrorMessage', () => {
    const { Text } = require('react-native');
    return {
        ErrorMessage: ({ message }: any) => <Text>{message}</Text>,
        WarningMessage: ({ message }: any) => <Text>{message}</Text>,
        SuccessMessage: ({ message }: any) => <Text>{message}</Text>
    };
});

import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

import CREQPayment from './CREQPayment';
import { payViaNfcTap } from '../../utils/NFCUtils';

const creqParams = {
    id: 'b7a90176',
    amount: 21,
    unit: 'sat',
    mints: ['https://mint.example.com']
};

const makeCashuStore = (overrides: any = {}) => ({
    mintUrls: ['https://mint.example.com'],
    mintBalances: { 'https://mint.example.com': 1000 },
    selectedMintUrl: 'https://mint.example.com',
    isOffline: false,
    previewSendForRequest: jest.fn(async (_mint: string, amount: number) => ({
        total: amount,
        overpay: 0
    })),
    sendTokenForRequest: jest.fn(),
    ...overrides
});
let CashuStore = makeCashuStore();
const ModalStore = {};

const renderView = (
    params: any = creqParams,
    invoice?: string,
    store: any = CashuStore
) =>
    render(
        <CREQPayment
            {...({
                navigation: { navigate: jest.fn() },
                route: {
                    params: {
                        creqParams: params,
                        creqString: 'creqAoWFhZA',
                        invoice
                    }
                },
                CashuStore: store,
                ModalStore
            } as any)}
        />
    );

const payButton = () =>
    screen.getByRole('button', { name: 'views.Cashu.CREQPayment.payViaNfc' });

describe('CREQPayment', () => {
    beforeEach(() => {
        CashuStore = makeCashuStore();
        (payViaNfcTap as jest.Mock).mockReset();
    });

    it('pays in one NFC session that checks the tag holds this request', async () => {
        (payViaNfcTap as jest.Mock).mockResolvedValue({
            status: 'paid',
            amount: 21
        });
        await renderView();

        await fireEvent.press(payButton());

        expect(payViaNfcTap).toHaveBeenCalledWith(ModalStore, CashuStore, {
            expected: creqParams,
            maxAmount: 21
        });
        // no token is created before the tap
        expect(CashuStore.sendTokenForRequest).not.toHaveBeenCalled();
        expect(screen.getByText('general.success')).toBeOnTheScreen();
        expect(screen.queryByRole('button')).toBeNull();
    });

    it('checks the tag against the Lightning invoice the request came with', async () => {
        (payViaNfcTap as jest.Mock).mockResolvedValue({
            status: 'paid',
            amount: 21
        });
        await renderView(creqParams, 'lnbc210n1xyz');

        await fireEvent.press(payButton());

        expect(payViaNfcTap).toHaveBeenCalledWith(ModalStore, CashuStore, {
            expected: creqParams,
            expectedInvoice: 'lnbc210n1xyz',
            maxAmount: 21
        });
    });

    it('shows why the payment failed and lets the user try again', async () => {
        (payViaNfcTap as jest.Mock).mockResolvedValue({
            status: 'failed',
            error: 'utils.NFCUtils.requestChanged'
        });
        await renderView();

        await fireEvent.press(payButton());

        expect(
            screen.getByText('utils.NFCUtils.requestChanged')
        ).toBeOnTheScreen();
        expect(payButton()).toBeOnTheScreen();
    });

    it('returns to the request after a cancelled tap', async () => {
        (payViaNfcTap as jest.Mock).mockResolvedValue({ status: 'cancelled' });
        await renderView();

        await fireEvent.press(payButton());

        expect(screen.queryByText('general.success')).toBeNull();
        expect(payButton()).toBeOnTheScreen();
    });

    it('disables paying without a mint that can cover the request', async () => {
        await renderView({ ...creqParams, amount: 5000 });

        expect(payButton()).toBeDisabled();
    });

    it('shows the real offline total and overpay warning and binds maxAmount', async () => {
        const offlineStore = makeCashuStore({
            isOffline: true,
            mintBalances: { 'https://mint.example.com': 100000 },
            previewSendForRequest: jest.fn(async () => ({
                total: 32768,
                overpay: 12768
            }))
        });
        const request = { ...creqParams, amount: 20000 };
        (payViaNfcTap as jest.Mock).mockResolvedValue({
            status: 'paid',
            amount: 32768
        });

        await renderView(request, undefined, offlineStore);

        expect(
            screen.getByText('views.Cashu.CREQPayment.offlineOverpayWarning')
        ).toBeOnTheScreen();
        expect(
            screen.container.queryAll((n) => n.type === 'Amount')[0].props.sats
        ).toBe(32768);

        await fireEvent.press(payButton());

        expect(payViaNfcTap).toHaveBeenCalledWith(ModalStore, offlineStore, {
            expected: request,
            maxAmount: 32768
        });
        expect(
            screen.container.queryAll((n) => n.type === 'Amount')[0].props.sats
        ).toBe(32768);
    });

    it('disables paying when offline proof preview fails', async () => {
        const offlineStore = makeCashuStore({
            isOffline: true,
            previewSendForRequest: jest.fn(async () => {
                throw new Error('Insufficient proofs');
            })
        });

        await renderView(creqParams, undefined, offlineStore);

        expect(screen.getByText('Insufficient proofs')).toBeOnTheScreen();
        expect(payButton()).toBeDisabled();
    });
});
