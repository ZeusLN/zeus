jest.mock('react-native', () => ({
    NativeModules: {
        LdkNodeModule: {
            receiveBolt11WithDescriptionHash: jest.fn(),
            receiveVariableAmountBolt11WithDescriptionHash: jest.fn(),
            spliceIn: jest.fn(),
            spliceOut: jest.fn(),
            createBuilder: jest.fn(),
            setNetwork: jest.fn(),
            setStorageDirPath: jest.fn(),
            setEsploraServer: jest.fn(),
            setGossipSourceRgs: jest.fn(),
            setPathfindingScoresSource: jest.fn(),
            setListeningAddresses: jest.fn(),
            setLiquiditySourceLsps1: jest.fn(),
            setLiquiditySourceLsps2: jest.fn(),
            setLiquiditySourceLsps7: jest.fn(),
            setTrustedPeers0conf: jest.fn(),
            setVssServer: jest.fn(),
            setVssBuildTimeout: jest.fn(),
            setVssFailOnError: jest.fn(),
            buildNode: jest.fn()
        }
    },
    Platform: { OS: 'ios' }
}));
const mockExists = jest.fn();
jest.mock('react-native-fs', () => ({
    exists: (...args: any[]) => mockExists(...args)
}));
jest.mock('../utils/VssAuthUtils', () => ({
    generateVssAuthHeaders: jest.fn(() => ({ Authorization: 'sig' }))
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

describe('LdkNodeInjection.utils.initializeNode', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        jest.spyOn(console, 'log').mockImplementation(() => {});
        LdkNodeModule.createBuilder.mockResolvedValue(undefined);
        LdkNodeModule.setNetwork.mockResolvedValue(undefined);
        LdkNodeModule.setStorageDirPath.mockResolvedValue(undefined);
        LdkNodeModule.setEsploraServer.mockResolvedValue(undefined);
        LdkNodeModule.setGossipSourceRgs.mockResolvedValue(undefined);
        LdkNodeModule.setPathfindingScoresSource.mockResolvedValue(undefined);
        LdkNodeModule.setLiquiditySourceLsps1.mockResolvedValue(undefined);
        LdkNodeModule.setLiquiditySourceLsps2.mockResolvedValue(undefined);
        LdkNodeModule.setLiquiditySourceLsps7.mockResolvedValue(undefined);
        LdkNodeModule.setTrustedPeers0conf.mockResolvedValue(undefined);
        LdkNodeModule.setVssServer.mockResolvedValue(undefined);
        LdkNodeModule.setVssBuildTimeout.mockResolvedValue(undefined);
        LdkNodeModule.setVssFailOnError.mockResolvedValue(undefined);
        LdkNodeModule.buildNode.mockResolvedValue({});
    });

    afterEach(() => jest.restoreAllMocks());

    it('skips VSS setters and RNFS.exists when vssConfig is omitted (offline local build)', async () => {
        await LdkNodeInjection.utils.initializeNode({
            network: 'bitcoin',
            storagePath: '/data/ldk/w1',
            esploraServerUrl: 'https://electrs.zeusln.com',
            rgsServerUrl: 'https://rgs.zeusln.com/snapshot/v2',
            mnemonic: 'abandon '.repeat(11) + 'about',
            hasLocalDb: true
        });

        expect(LdkNodeModule.createBuilder).toHaveBeenCalledTimes(1);
        expect(LdkNodeModule.setNetwork).toHaveBeenCalledWith('bitcoin');
        expect(LdkNodeModule.setStorageDirPath).toHaveBeenCalledWith(
            '/data/ldk/w1'
        );
        expect(LdkNodeModule.setEsploraServer).toHaveBeenCalledWith(
            'https://electrs.zeusln.com'
        );
        expect(LdkNodeModule.setGossipSourceRgs).toHaveBeenCalledWith(
            'https://rgs.zeusln.com/snapshot/v2'
        );
        expect(mockExists).not.toHaveBeenCalled();
        expect(LdkNodeModule.setVssServer).not.toHaveBeenCalled();
        expect(LdkNodeModule.setVssBuildTimeout).not.toHaveBeenCalled();
        expect(LdkNodeModule.setVssFailOnError).not.toHaveBeenCalled();
        expect(LdkNodeModule.buildNode).toHaveBeenCalledTimes(1);
    });

    it('reuses caller-supplied hasLocalDb without calling RNFS.exists again when VSS is enabled', async () => {
        await LdkNodeInjection.utils.initializeNode({
            network: 'bitcoin',
            storagePath: '/data/ldk/w1',
            esploraServerUrl: 'https://electrs.zeusln.com',
            mnemonic: 'abandon '.repeat(11) + 'about',
            vssConfig: { url: 'https://vss.example.com', storeId: 'abc' },
            hasLocalDb: true,
            failOnVssError: false
        });

        expect(mockExists).not.toHaveBeenCalled();
        expect(LdkNodeModule.setVssServer).toHaveBeenCalledWith(
            'https://vss.example.com',
            'abc',
            { Authorization: 'sig' }
        );
        expect(LdkNodeModule.setVssBuildTimeout).toHaveBeenCalledWith(30);
        expect(LdkNodeModule.setVssFailOnError).toHaveBeenCalledWith(false);
    });

    it('runs createBuilder before batched setters and setters before buildNode', async () => {
        const events: string[] = [];
        let releaseNetwork!: () => void;
        LdkNodeModule.createBuilder.mockImplementation(async () => {
            events.push('createBuilder');
        });
        LdkNodeModule.setNetwork.mockImplementation(
            () =>
                new Promise<void>((resolve) => {
                    events.push('setNetwork:start');
                    releaseNetwork = () => {
                        events.push('setNetwork:end');
                        resolve();
                    };
                })
        );
        LdkNodeModule.setStorageDirPath.mockImplementation(async () => {
            events.push('setStorageDirPath');
        });
        LdkNodeModule.setEsploraServer.mockImplementation(async () => {
            events.push('setEsploraServer');
        });
        LdkNodeModule.buildNode.mockImplementation(async () => {
            events.push('buildNode');
            return {};
        });

        const initPromise = LdkNodeInjection.utils.initializeNode({
            network: 'bitcoin',
            storagePath: '/data/ldk/w1',
            esploraServerUrl: 'https://electrs.zeusln.com',
            mnemonic: 'abandon '.repeat(11) + 'about'
        });
        await Promise.resolve();
        await Promise.resolve();

        // Storage and Esplora were dispatched concurrently while setNetwork was still pending
        expect(events[0]).toBe('createBuilder');
        expect(events).toContain('setNetwork:start');
        expect(events).toContain('setStorageDirPath');
        expect(events).toContain('setEsploraServer');
        expect(events).not.toContain('buildNode');

        releaseNetwork();
        await initPromise;
        expect(events[events.length - 1]).toBe('buildNode');
    });
});
