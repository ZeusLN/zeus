jest.mock('react-native', () => ({
    NativeModules: {
        LdkNodeModule: {
            receiveBolt11WithDescriptionHash: jest.fn(),
            receiveVariableAmountBolt11WithDescriptionHash: jest.fn(),
            spliceIn: jest.fn(),
            spliceOut: jest.fn()
        }
    },
    Platform: { OS: 'ios' }
}));
jest.mock('react-native-fs', () => ({}));
jest.mock('../utils/VssAuthUtils', () => ({
    generateVssAuthHeaders: jest.fn()
}));

import { NativeModules } from 'react-native';
import LdkNodeInjection from './LdkNodeInjection';

// typed by ldknode/LdkNode.d.ts; jest.fn() here
const LdkNodeModule = NativeModules.LdkNodeModule as unknown as Record<
    string,
    jest.Mock
>;
const HASH = 'ab'.repeat(32);

// LdkNode.test.ts mocks the whole injection, so these pin the positional
// arguments the native methods receive
describe('LdkNodeInjection bolt11 with a description hash', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('passes amount, hash and expiry in order and returns the invoice', async () => {
        LdkNodeModule.receiveBolt11WithDescriptionHash.mockResolvedValue({
            invoice: 'lnbcrt-fixed'
        });

        const invoice =
            await LdkNodeInjection.bolt11.receiveBolt11WithDescriptionHash({
                amountMsat: 21000,
                descriptionHash: HASH,
                expirySecs: 3600
            });

        expect(
            LdkNodeModule.receiveBolt11WithDescriptionHash
        ).toHaveBeenCalledWith(21000, HASH, 3600);
        expect(invoice).toBe('lnbcrt-fixed');
    });

    it('passes hash and expiry in order for a variable amount and returns the invoice', async () => {
        LdkNodeModule.receiveVariableAmountBolt11WithDescriptionHash.mockResolvedValue(
            { invoice: 'lnbcrt-variable' }
        );

        const invoice =
            await LdkNodeInjection.bolt11.receiveVariableAmountBolt11WithDescriptionHash(
                { descriptionHash: HASH, expirySecs: 3600 }
            );

        expect(
            LdkNodeModule.receiveVariableAmountBolt11WithDescriptionHash
        ).toHaveBeenCalledWith(HASH, 3600);
        expect(invoice).toBe('lnbcrt-variable');
    });
});

describe('LdkNodeInjection splices', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('passes the channel, peer and amount of a splice-in in order', async () => {
        await LdkNodeInjection.channel.spliceIn({
            userChannelId: 'user-chan',
            counterpartyNodeId: '02peer',
            spliceAmountSats: 50000
        });

        expect(LdkNodeModule.spliceIn).toHaveBeenCalledWith(
            'user-chan',
            '02peer',
            50000,
            0
        );
    });

    it('passes the address of a splice-out before its amount', async () => {
        await LdkNodeInjection.channel.spliceOut({
            userChannelId: 'user-chan',
            counterpartyNodeId: '02peer',
            address: 'tb1qdestination',
            spliceAmountSats: 30000
        });

        expect(LdkNodeModule.spliceOut).toHaveBeenCalledWith(
            'user-chan',
            '02peer',
            'tb1qdestination',
            30000,
            0
        );
    });

    it('passes a chosen fee rate last', async () => {
        const channel = {
            userChannelId: 'user-chan',
            counterpartyNodeId: '02peer',
            spliceAmountSats: 50000,
            feeRatePerKw: 2500
        };
        await LdkNodeInjection.channel.spliceIn(channel);
        await LdkNodeInjection.channel.spliceOut({
            ...channel,
            address: 'tb1qdestination'
        });

        expect(LdkNodeModule.spliceIn).toHaveBeenCalledWith(
            'user-chan',
            '02peer',
            50000,
            2500
        );
        expect(LdkNodeModule.spliceOut).toHaveBeenCalledWith(
            'user-chan',
            '02peer',
            'tb1qdestination',
            50000,
            2500
        );
    });
});
