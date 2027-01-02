// The payment parked by the graph sync prompt is replayed at the end of
// fetchDataCore. Like a deep link it must wait for the login.
jest.mock('../../utils/LocaleUtils');

import { sourceMethods } from '../../backends/lncTestUtils';

function setup({
    pendingPaymentData,
    authRequired
}: {
    pendingPaymentData: any;
    authRequired: () => boolean;
}) {
    const clearPendingPaymentData = jest.fn(async () => {});
    const Wallet = sourceMethods(
        'views/Wallet/Wallet.tsx',
        'Wallet',
        ['processPendingGraphSyncPayment'],
        {
            loadPendingPaymentData: async () => pendingPaymentData,
            clearPendingPaymentData
        }
    );
    const view = new Wallet();
    const navigation = { navigate: jest.fn() };
    view.props = {
        SettingsStore: { externalInputAuthRequired: jest.fn(authRequired) },
        navigation
    };
    return { view, navigation, clearPendingPaymentData };
}

describe('Wallet.processPendingGraphSyncPayment', () => {
    const invoice = { payment_request: 'lnbc1parked' };
    const keysend = { pubkey: '02'.padEnd(66, 'a'), amount: '1000' };

    it('opens PaymentRequest for a parked invoice when no login is required', async () => {
        const { view, navigation } = setup({
            pendingPaymentData: invoice,
            authRequired: () => false
        });

        await view.processPendingGraphSyncPayment();

        expect(navigation.navigate).toHaveBeenCalledWith('PaymentRequest', {
            paymentRequest: 'lnbc1parked',
            fromGraphSync: true
        });
    });

    it('does not open PaymentRequest while login is required or POS is active', async () => {
        const { view, navigation, clearPendingPaymentData } = setup({
            pendingPaymentData: invoice,
            authRequired: () => true
        });

        await view.processPendingGraphSyncPayment();

        expect(navigation.navigate).not.toHaveBeenCalled();
        expect(clearPendingPaymentData).not.toHaveBeenCalled();
    });

    it('does not open Send for a parked keysend while login is required', async () => {
        const { view, navigation } = setup({
            pendingPaymentData: keysend,
            authRequired: () => true
        });

        await view.processPendingGraphSyncPayment();

        expect(navigation.navigate).not.toHaveBeenCalled();
    });

    it('opens Send for a parked keysend when no login is required', async () => {
        const { view, navigation } = setup({
            pendingPaymentData: keysend,
            authRequired: () => false
        });

        await view.processPendingGraphSyncPayment();

        expect(navigation.navigate).toHaveBeenCalledWith('Send', {
            destination: keysend.pubkey,
            satAmount: '1000',
            transactionType: 'Keysend',
            fromGraphSync: true
        });
    });
});
