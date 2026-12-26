jest.mock('react-native', () => ({
    NativeModules: {
        LdkNodeModule: {
            receiveBolt11WithDescriptionHash: jest.fn(),
            receiveVariableAmountBolt11WithDescriptionHash: jest.fn(),
            peerUsesPqTransport: jest.fn(),
            connectPq: jest.fn(),
            listPqChannels: jest.fn(),
            openPqChannel: jest.fn(),
            closePqChannel: jest.fn()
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

describe('LdkNodeInjection PQ transport and channel bridge methods', () => {
    const NODE_ID = '02' + 'aa'.repeat(32);
    const MLKEM_HEX = 'bb'.repeat(1184);

    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('forwards peerUsesPqTransport and unwraps nullable boolean', async () => {
        LdkNodeModule.peerUsesPqTransport.mockResolvedValueOnce({
            usesPq: true
        });
        LdkNodeModule.peerUsesPqTransport.mockResolvedValueOnce({
            usesPq: null
        });

        expect(await LdkNodeInjection.peers.peerUsesPqTransport(NODE_ID)).toBe(
            true
        );
        expect(await LdkNodeInjection.peers.peerUsesPqTransport(NODE_ID)).toBe(
            null
        );
        expect(LdkNodeModule.peerUsesPqTransport).toHaveBeenCalledWith(NODE_ID);
    });

    it('forwards connectPq arguments in order', async () => {
        LdkNodeModule.connectPq.mockResolvedValueOnce(undefined);

        await LdkNodeInjection.peers.connectPq({
            nodeId: NODE_ID,
            mlkemPubkeyHex: MLKEM_HEX,
            address: '127.0.0.1:9735'
        });

        expect(LdkNodeModule.connectPq).toHaveBeenCalledWith(
            NODE_ID,
            MLKEM_HEX,
            '127.0.0.1:9735'
        );
    });

    it('unwraps listPqChannels array', async () => {
        const sample = [
            {
                channelId: 'cc'.repeat(32),
                counterpartyNodeId: NODE_ID,
                channelCryptoType: 'p2mr_hashstone_tree',
                phase: 'normal',
                isOpener: true,
                fundingSatoshis: 500000,
                fundingTxo_txid: 'dd'.repeat(32),
                fundingTxo_vout: 0,
                localBalanceMsat: 250000000,
                remoteBalanceMsat: 250000000,
                activeHtlcs: 0,
                fundingGen: 1,
                shrincsFundingRemaining: 255
            }
        ];
        LdkNodeModule.listPqChannels.mockResolvedValueOnce({
            channels: sample
        });

        const channels = await LdkNodeInjection.channel.listPqChannels();
        expect(channels).toEqual(sample);
    });

    it('passes openPqChannel arguments with defaults and unwraps channelId', async () => {
        const chanId = 'ee'.repeat(32);
        LdkNodeModule.openPqChannel.mockResolvedValueOnce({
            channelId: chanId
        });

        const id = await LdkNodeInjection.channel.openPqChannel({
            nodeId: NODE_ID,
            fundingSatoshis: 100000,
            preferredType: 'p2mr_hashstone_tree'
        });

        expect(LdkNodeModule.openPqChannel).toHaveBeenCalledWith(
            NODE_ID,
            100000,
            0,
            'p2mr_hashstone_tree'
        );
        expect(id).toBe(chanId);
    });

    it('passes closePqChannel arguments in order', async () => {
        const chanId = 'ff'.repeat(32);
        LdkNodeModule.closePqChannel.mockResolvedValueOnce(undefined);

        await LdkNodeInjection.channel.closePqChannel({
            channelId: chanId,
            destinationAddress: 'tbs1qexample',
            feeSatoshis: 1500,
            useEmergencyShrincs: true
        });

        expect(LdkNodeModule.closePqChannel).toHaveBeenCalledWith(
            chanId,
            'tbs1qexample',
            1500,
            true
        );
    });
});
