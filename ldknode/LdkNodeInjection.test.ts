jest.mock('react-native', () => ({
    NativeModules: {
        LdkNodeModule: {
            receiveBolt11WithDescriptionHash: jest.fn(),
            receiveVariableAmountBolt11WithDescriptionHash: jest.fn()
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
