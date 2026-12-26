// The Refund screen for a swap with no stored lockup transaction: the host
// is asked first, then the user's mempool instance. Mocks as in
// Refund.test.tsx.
jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../../lndmobile/LndMobileInjection', () => ({
    swaps: { buildRefundTransaction: jest.fn() }
}));
jest.mock('../../utils/BackendUtils', () => ({
    getMyNodeInfo: jest.fn(),
    supportsOnchainSends: () => false
}));
jest.mock('../../stores/Stores', () => ({ nodeInfoStore: { nodeInfo: {} } }));
jest.mock('../../models/NodeInfo', () => ({
    __esModule: true,
    default: class {
        currentBlockHeight: number;
        constructor(data: any) {
            this.currentBlockHeight = data?.block_height || 0;
        }
    }
}));
jest.mock('../../utils/LocaleUtils', () => ({
    localeString: (key: string) => key,
    pascalToHumanReadable: (s: string) => s
}));
jest.mock('../../utils/ThemeUtils', () => ({ themeColor: () => '#000' }));
jest.mock('../../utils/UnitsUtils', () => ({
    numberWithCommas: (x: number | string) => String(x)
}));
jest.mock('@react-native-documents/picker', () => ({
    saveDocuments: jest.fn()
}));
jest.mock('../../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress, disabled }: any) => (
        <Pressable role="button" onPress={onPress} disabled={disabled}>
            <Text>{title}</Text>
        </Pressable>
    );
});
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/KeyValue', () => 'KeyValue');
jest.mock('../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../components/OnchainFeeInput', () => 'OnchainFeeInput');
jest.mock('../../components/Screen', () => 'Screen');
jest.mock('../../components/Switch', () => 'Switch');
jest.mock('../../components/Text', () => 'Text');
jest.mock('../../components/Accordion', () => 'Accordion');
jest.mock('../../components/AddressInput', () => 'AddressInput');
jest.mock('../../components/SuccessErrorMessage', () => {
    const { Text } = require('react-native');
    return {
        ErrorMessage: ({ message }: any) => (
            <Text testID="error">{message}</Text>
        ),
        SuccessMessage: ({ message }: any) => (
            <Text testID="success">{message}</Text>
        )
    };
});
jest.mock('../../components/layout/Row', () => ({ Row: 'Row' }));

import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import RefundSwap from './Refund';
import lndMobile from '../../lndmobile/LndMobileInjection';

const nativeBuild = lndMobile.swaps.buildRefundTransaction as jest.Mock;

const DESTINATION = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';

// a funded swap whose host never reported the lockup transaction
const SWAP = {
    id: 'swap',
    endpoint: 'https://provider.test/v2',
    swapTreeDetails: {
        claimLeaf: { output: 'c1' },
        refundLeaf: { output: 'r1' }
    },
    refundPrivateKey: 'priv',
    servicePubKey: 'pub',
    timeoutBlockHeight: 900000,
    effectiveLockupAddress: 'bc1plockup'
};

const hostOfType = (type: string) =>
    screen.container.queryAll((n) => n.type === type)[0];

// Opens the refund screen with the host's and the mempool instance's
// answers, enters a destination and a fee, turns on Uncooperative refund
// if asked, and presses Initiate refund
const refund = async ({
    fromHost,
    fromMempool,
    mempoolThrows,
    uncooperative,
    swap = {}
}: {
    fromHost?: any;
    fromMempool?: any;
    mempoolThrows?: boolean;
    uncooperative?: boolean;
    swap?: any;
}) => {
    const store = {
        getLockupTransaction: jest.fn().mockResolvedValue(fromHost),
        getLockupTransactionFromMempool: mempoolThrows
            ? jest.fn().mockRejectedValue(new Error('unexpected'))
            : jest.fn().mockResolvedValue(fromMempool),
        updateSwapOnRefund: jest.fn().mockResolvedValue(true),
        broadcastSwapTransaction: jest.fn().mockResolvedValue('txid-refund')
    };
    await render(
        <RefundSwap
            {...({
                navigation: { navigate: jest.fn(), setParams: jest.fn() },
                route: { params: { swapData: { ...SWAP, ...swap } } },
                SwapStore: store,
                NodeInfoStore: { nodeInfo: {} },
                InvoicesStore: {}
            } as any)}
        />
    );
    await fireEvent.changeText(hostOfType('AddressInput'), DESTINATION);
    await fireEvent(hostOfType('OnchainFeeInput'), 'changeFee', '3');
    if (uncooperative) await fireEvent(hostOfType('Switch'), 'valueChange');
    await pressRefund();
    return store;
};

const pressRefund = () =>
    fireEvent.press(
        screen.getByRole('button', { name: 'views.Swaps.initiateRefund' })
    );

const errorShown = () => screen.queryByTestId('error')?.props.children;
const successShown = () => screen.queryByTestId('success')?.props.children;
const builtWithHex = () =>
    nativeBuild.mock.calls.map(([args]) => args.transactionHex);

beforeEach(() => {
    nativeBuild.mockReset();
    nativeBuild.mockResolvedValue('signedhex');
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe('RefundSwap without a stored lockup transaction', () => {
    it('builds the refund with the lockup transaction from the mempool instance when the host has none', async () => {
        const store = await refund({
            fromMempool: { id: 'lockup-txid', hex: 'mempoolhex' }
        });

        expect(store.getLockupTransactionFromMempool).toHaveBeenCalledWith(
            expect.objectContaining({ id: 'swap' })
        );
        expect(builtWithHex()).toEqual(['mempoolhex']);
        expect(successShown()).toContain('txid-refund');
    });

    it('does not ask the mempool instance when the host returns the lockup transaction', async () => {
        const store = await refund({
            fromHost: { id: 'lockup-txid', hex: 'hosthex' },
            fromMempool: { id: 'lockup-txid', hex: 'mempoolhex' }
        });

        expect(store.getLockupTransactionFromMempool).not.toHaveBeenCalled();
        expect(builtWithHex()).toEqual(['hosthex']);
    });

    it('says the lockup transaction could not be found, without building, when neither has it', async () => {
        const store = await refund({});

        expect(nativeBuild).not.toHaveBeenCalled();
        expect(store.broadcastSwapTransaction).not.toHaveBeenCalled();
        expect(errorShown()).toBe('views.Swaps.lockupTransactionUnavailable');
        // loading is reset, so the button can be pressed again
        expect(
            screen.getByRole('button', { name: 'views.Swaps.initiateRefund' })
        ).toBeEnabled();
    });

    it("builds with the mempool instance's lockup transaction when the host's has no hex", async () => {
        const store = await refund({
            fromHost: { id: 'lockup-txid' },
            fromMempool: { id: 'lockup-txid', hex: 'mempoolhex' }
        });

        expect(store.getLockupTransactionFromMempool).toHaveBeenCalled();
        expect(builtWithHex()).toEqual(['mempoolhex']);
    });

    it("says the same when the host's lockup transaction has no hex and the mempool instance has none", async () => {
        await refund({ fromHost: { id: 'lockup-txid' } });

        expect(nativeBuild).not.toHaveBeenCalled();
        expect(errorShown()).toBe('views.Swaps.lockupTransactionUnavailable');
    });

    it('does not build with a lookup result that has no hex', async () => {
        await refund({ fromMempool: { id: 'lockup-txid' } });

        expect(nativeBuild).not.toHaveBeenCalled();
        expect(errorShown()).toBe('views.Swaps.lockupTransactionUnavailable');
    });

    it('looks up a stored lockup transaction that has no hex', async () => {
        const store = await refund({
            swap: { lockupTransaction: { id: 'lockup-txid' } },
            fromHost: { id: 'lockup-txid', hex: 'hosthex' }
        });

        expect(store.getLockupTransaction).toHaveBeenCalled();
        expect(builtWithHex()).toEqual(['hosthex']);
    });

    it('asks the host again when Initiate refund is pressed again', async () => {
        const store = await refund({ fromHost: { id: 'lockup-txid' } });
        await pressRefund();

        expect(store.getLockupTransaction).toHaveBeenCalledTimes(2);
        expect(nativeBuild).not.toHaveBeenCalled();
    });

    // an uncooperative refund does not need the host, which may be offline
    it('asks only the mempool instance with Uncooperative refund on when it has the lockup transaction', async () => {
        const store = await refund({
            uncooperative: true,
            fromHost: { id: 'lockup-txid', hex: 'hosthex' },
            fromMempool: { id: 'lockup-txid', hex: 'mempoolhex' }
        });

        expect(store.getLockupTransaction).not.toHaveBeenCalled();
        expect(builtWithHex()).toEqual(['mempoolhex']);
    });

    it('asks the host after the mempool instance with Uncooperative refund on when that has none', async () => {
        const store = await refund({
            uncooperative: true,
            fromHost: { id: 'lockup-txid', hex: 'hosthex' }
        });

        const [mempoolCall] =
            store.getLockupTransactionFromMempool.mock.invocationCallOrder;
        const [hostCall] = store.getLockupTransaction.mock.invocationCallOrder;
        expect(mempoolCall).toBeLessThan(hostCall);
        expect(builtWithHex()).toEqual(['hosthex']);
    });

    it('resets loading when a lookup throws', async () => {
        await refund({ mempoolThrows: true });

        expect(nativeBuild).not.toHaveBeenCalled();
        expect(
            screen.getByRole('button', { name: 'views.Swaps.initiateRefund' })
        ).toBeEnabled();
    });
});
