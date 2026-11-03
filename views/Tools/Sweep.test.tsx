jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../../stores/Stores', () => ({}));
jest.mock('react-native-blob-util', () => ({}));
jest.mock('react-native-randombytes', () => ({
    randomBytes: (n: number) => jest.requireActual('crypto').randomBytes(n)
}));
jest.mock('../../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        isLNDBased: () => false,
        supportsOnchainSendMax: () => true,
        sendCoins: jest.fn()
    }
}));
jest.mock('../../utils/UrlUtils', () => ({ __esModule: true, default: {} }));
jest.mock('../../utils/AddressUtils', () => ({
    isValidBitcoinAddressForNode: () => true
}));
// uses the en.json text for the confirmation, substituted the way
// localeString does, so the test fails if code and placeholders disagree
jest.mock('../../utils/LocaleUtils', () => ({
    localeString: (key: string, substitutions?: { [key: string]: string }) =>
        key === 'views.Sweep.confirm'
            ? Object.entries(substitutions || {}).reduce(
                  (text, [subKey, value]) =>
                      text.split(`{{${subKey}}}`).join(value),
                  require('../../locales/en.json')[key] as string
              )
            : key
}));
jest.mock('../../utils/ThemeUtils', () => ({ themeColor: () => '#000' }));
jest.mock('../../components/Amount', () => 'Amount');
// the send guard tests set mockIgnoreDisabled so they can press as a tap
// landing in the same frame the guard was taken would; the prop is
// checked on its own
const mockButtonProps: { current: any } = { current: null };
const mockIgnoreDisabled = { current: false };
jest.mock('../../components/Button', () => {
    const { Text, TouchableOpacity } = require('react-native');
    return (props: any) => {
        mockButtonProps.current = props;
        return (
            <TouchableOpacity
                accessibilityRole="button"
                onPress={props.onPress}
                disabled={mockIgnoreDisabled.current ? false : props.disabled}
            >
                <Text>{props.title}</Text>
            </TouchableOpacity>
        );
    };
});
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/OnchainFeeInput', () => {
    const { TextInput } = require('react-native');
    return ({ fee, onChangeFee }: any) => (
        <TextInput testID="fee" value={fee} onChangeText={onChangeFee} />
    );
});
jest.mock('../../components/OnchainSendInFlightNotice', () => {
    const { Text } = require('react-native');
    return ({ TransactionsStore }: any) =>
        TransactionsStore.onchainSendInFlight ? (
            <Text>OnchainSendInFlightNotice</Text>
        ) : null;
});
jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../components/SuccessErrorMessage', () => ({
    WarningMessage: 'WarningMessage'
}));
jest.mock('../../components/TextInput', () => 'TextInput');

import * as React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import Sweep from './Sweep';
import RealTransactionsStore from '../../stores/TransactionsStore';
import BackendUtils from '../../utils/BackendUtils';

const DESTINATION = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';

const renderSweep = async (implementation = 'lnd', fee?: string) => {
    const TransactionsStore = { sendCoins: jest.fn() };
    const navigation = {
        navigate: jest.fn(),
        addListener: jest.fn(() => jest.fn())
    };
    await render(
        <Sweep
            {...({
                navigation,
                route: { params: { destination: DESTINATION } },
                BalanceStore: {
                    confirmedBlockchainBalance: 1500000,
                    unconfirmedBlockchainBalance: 250000
                },
                SettingsStore: { implementation },
                TransactionsStore,
                InvoicesStore: {},
                ModalStore: {}
            } as any)}
        />
    );
    if (fee !== undefined) {
        await fireEvent.changeText(screen.getByTestId('fee'), fee);
    }
    await fireEvent.press(screen.getByText('views.Send.sendCoins'));
    return { TransactionsStore, navigation };
};

// presses the Alert button with the given locale key
const pressAlertButton = async (text: string) => {
    const buttons = (Alert.alert as jest.Mock).mock.calls[0][2];
    await act(async () => {
        buttons.find((b: any) => b.text === text).onPress();
    });
};

describe('Sweep', () => {
    beforeEach(() => {
        jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    });

    afterEach(() => jest.restoreAllMocks());

    it('asks for confirmation with amount, destination and fee rate before sending', async () => {
        const { TransactionsStore, navigation } = await renderSweep();

        expect(TransactionsStore.sendCoins).not.toHaveBeenCalled();
        expect(navigation.navigate).not.toHaveBeenCalled();
        expect(Alert.alert).toHaveBeenCalledTimes(1);
        expect((Alert.alert as jest.Mock).mock.calls[0][1]).toBe(
            'Send the whole on-chain balance (1,750,000 sats, less the ' +
                `network fee) to ${DESTINATION} at 2 sat/vB?`
        );
    });

    it('sends everything once confirmed', async () => {
        const { TransactionsStore, navigation } = await renderSweep();

        await pressAlertButton('general.confirm');

        expect(TransactionsStore.sendCoins).toHaveBeenCalledWith({
            addr: DESTINATION,
            sat_per_vbyte: '2',
            send_all: true,
            spend_unconfirmed: true
        });
        expect(navigation.navigate).toHaveBeenCalledWith('SendingOnChain');
    });

    it('quotes only the confirmed balance on CLNRest', async () => {
        await renderSweep('cln-rest');

        expect((Alert.alert as jest.Mock).mock.calls[0][1]).toBe(
            'Send the whole on-chain balance (1,500,000 sats, less the ' +
                `network fee) to ${DESTINATION} at 2 sat/vB?`
        );
    });

    it('uses amount all on CLNRest once confirmed', async () => {
        const { TransactionsStore } = await renderSweep('cln-rest');

        await pressAlertButton('general.confirm');

        expect(TransactionsStore.sendCoins).toHaveBeenCalledWith({
            addr: DESTINATION,
            sat_per_vbyte: '2',
            amount: 'all',
            spend_unconfirmed: true
        });
    });

    it.each(['', '0', '-1', 'abc', '2001', '2.5', '1e3', '0x10', ' 2'])(
        'does not offer to send at a fee rate of %p',
        async (fee) => {
            const { TransactionsStore } = await renderSweep('lnd', fee);

            expect(Alert.alert).not.toHaveBeenCalled();
            expect(TransactionsStore.sendCoins).not.toHaveBeenCalled();
        }
    );

    it('sends at a fee rate typed into the fee field', async () => {
        const { TransactionsStore } = await renderSweep('lnd', '15');

        expect((Alert.alert as jest.Mock).mock.calls[0][1]).toContain(
            'at 15 sat/vB?'
        );
        await pressAlertButton('general.confirm');
        expect(TransactionsStore.sendCoins).toHaveBeenCalledWith(
            expect.objectContaining({ sat_per_vbyte: '15' })
        );
    });

    it('sends nothing when cancelled', async () => {
        const { TransactionsStore, navigation } = await renderSweep();

        await pressAlertButton('general.cancel');

        expect(TransactionsStore.sendCoins).not.toHaveBeenCalled();
        expect(navigation.navigate).not.toHaveBeenCalled();
    });
});

const sendCoins = BackendUtils.sendCoins as jest.Mock;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const newStore = () =>
    new RealTransactionsStore(
        { implementation: 'lnd', settings: {} } as any,
        { nodeInfo: { currentBlockHeight: 800000 } } as any,
        { resetOpenChannel: jest.fn() } as any,
        { getCombinedBalance: jest.fn() } as any,
        {} as any
    );

const focusListeners: Array<() => void> = [];
const removeFocusListener = jest.fn();
const guardNavigation = {
    navigate: jest.fn(),
    addListener: jest.fn((event: string, listener: () => void) => {
        if (event === 'focus') focusListeners.push(listener);
        return removeFocusListener;
    })
};
const focus = () => focusListeners.forEach((listener) => listener());

const renderGuardedSweep = (
    store: RealTransactionsStore,
    { implementation = 'lnd', confirmedBlockchainBalance = 100000 } = {}
) =>
    render(
        <Sweep
            {...({
                navigation: guardNavigation,
                route: { params: { destination: 'bc1qdestination' } },
                TransactionsStore: store,
                SettingsStore: { implementation },
                BalanceStore: {
                    confirmedBlockchainBalance,
                    unconfirmedBlockchainBalance: 0
                }
            } as any)}
        />
    );

const pressSend = () =>
    fireEvent.press(screen.getByText('views.Send.sendCoins'));

// the confirmation is accepted at once, so these cover the send that
// follows it
describe('Sweep send guard', () => {
    beforeEach(() => {
        jest.spyOn(Alert, 'alert').mockImplementation(
            (_title, _message, buttons: any) =>
                buttons.find((b: any) => b.text === 'general.confirm').onPress()
        );
        sendCoins.mockReset();
        guardNavigation.navigate.mockReset();
        removeFocusListener.mockReset();
        focusListeners.length = 0;
        mockButtonProps.current = null;
        mockIgnoreDisabled.current = true;
    });

    afterEach(() => {
        mockIgnoreDisabled.current = false;
        jest.restoreAllMocks();
    });

    it('sweeps with send_all on LND', async () => {
        sendCoins.mockReturnValue(new Promise(() => undefined));
        await renderGuardedSweep(newStore());

        await pressSend();

        expect(sendCoins).toHaveBeenCalledWith({
            addr: 'bc1qdestination',
            sat_per_vbyte: '2',
            send_all: true,
            spend_unconfirmed: true
        });
        expect(guardNavigation.navigate).toHaveBeenCalledWith('SendingOnChain');
    });

    it("sweeps with amount 'all' on CLN", async () => {
        sendCoins.mockReturnValue(new Promise(() => undefined));
        await renderGuardedSweep(newStore(), { implementation: 'cln-rest' });

        await pressSend();

        expect(sendCoins).toHaveBeenCalledWith({
            addr: 'bc1qdestination',
            sat_per_vbyte: '2',
            amount: 'all',
            spend_unconfirmed: true
        });
    });

    it('sends once when Send Coins is pressed twice', async () => {
        sendCoins.mockReturnValue(new Promise(() => undefined));
        await renderGuardedSweep(newStore());

        await pressSend();
        await pressSend();

        expect(sendCoins).toHaveBeenCalledTimes(1);
        expect(guardNavigation.navigate).toHaveBeenCalledTimes(1);
    });

    // a local node can answer before SendingOnChain covers the screen; a
    // second send_all would fail on the spent wallet and replace the success
    it('sends once when the first sweep answers before the second press', async () => {
        sendCoins.mockResolvedValueOnce({ txid: 'txid1' });
        sendCoins.mockRejectedValueOnce(new Error('insufficient funds'));
        const store = newStore();
        await renderGuardedSweep(store);

        await pressSend();
        await flush();
        expect(store.onchainSendInFlight).toBe(false);
        await pressSend();
        await flush();

        expect(sendCoins).toHaveBeenCalledTimes(1);
        expect(store.publishSuccess).toBe(true);
        expect(store.error).toBe(false);
    });

    it('sweeps again after coming back to the screen (Try Again)', async () => {
        sendCoins.mockRejectedValueOnce(new Error('insufficient funds'));
        sendCoins.mockResolvedValueOnce({ txid: 'txid2' });
        const store = newStore();
        await renderGuardedSweep(store);

        await pressSend();
        await flush();
        expect(store.error).toBe(true);

        focus();
        await pressSend();

        expect(sendCoins).toHaveBeenCalledTimes(2);
    });

    it('disables Send Coins and explains why while a send is in flight', async () => {
        const store = newStore();
        store.onchainSendInFlight = true;
        await renderGuardedSweep(store);

        expect(mockButtonProps.current.disabled).toBe(true);
        expect(screen.getByText('OnchainSendInFlightNotice')).toBeTruthy();
    });

    it('enables Send Coins when no send is in flight', async () => {
        await renderGuardedSweep(newStore());

        expect(mockButtonProps.current.disabled).toBe(false);
        expect(screen.queryByText('OnchainSendInFlightNotice')).toBeNull();
    });

    // Android back leaves SendingOnChain while a send is loading, and a
    // wallet switch keeps the store's guard. A sweep started then would be
    // refused by the store and land on a blank SendingOnChain, or on the
    // earlier send's outcome shown as the sweep's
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
        store.reset();
        await renderGuardedSweep(store);

        await pressSend();

        expect(sendCoins).toHaveBeenCalledTimes(1);
        expect(guardNavigation.navigate).not.toHaveBeenCalled();

        // the earlier send settles and the screen can sweep
        resolveEarlier({ txid: 'txid-earlier' });
        await flush();
        sendCoins.mockReturnValueOnce(new Promise(() => undefined));
        await pressSend();

        expect(sendCoins).toHaveBeenCalledTimes(2);
        expect(sendCoins.mock.calls[1][0].addr).toBe('bc1qdestination');
        expect(guardNavigation.navigate).toHaveBeenCalledWith('SendingOnChain');
    });

    it('removes the focus listener on unmount', async () => {
        const { unmount } = await renderGuardedSweep(newStore());

        await unmount();

        expect(removeFocusListener).toHaveBeenCalledTimes(1);
    });
});
