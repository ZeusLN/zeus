const mockMkdir = jest.fn();
const mockExists = jest.fn();
const mockStart = jest.fn();
const mockGenerateMnemonic = jest.fn();
const mockMnemonicToSeed = jest.fn();
const mockInitializeNode = jest.fn();
const mockDeriveVssKey = jest.fn();

jest.mock('react-native', () => ({
    Platform: { OS: 'ios' }
}));

jest.mock('react-native-fs', () => ({
    DocumentDirectoryPath: '/mock/documents',
    mkdir: (...args: any[]) => mockMkdir(...args),
    exists: (...args: any[]) => mockExists(...args),
    unlink: jest.fn()
}));

jest.mock('../ldknode/LdkNodeInjection', () => ({
    __esModule: true,
    default: {
        node: { start: (...args: any[]) => mockStart(...args) },
        mnemonic: {
            generateMnemonic: (...args: any[]) => mockGenerateMnemonic(...args)
        },
        crypto: {
            mnemonicToSeed: (...args: any[]) => mockMnemonicToSeed(...args)
        },
        utils: {
            initializeNode: (...args: any[]) => mockInitializeNode(...args)
        }
    }
}));

jest.mock('./LocaleUtils', () => ({
    localeString: (key: string) => key
}));

jest.mock('./VssAuthUtils', () => ({
    deriveVssSigningKeyFromSeed: (...args: any[]) => mockDeriveVssKey(...args)
}));

import { Platform } from 'react-native';
import {
    createLdkNodeDirectory,
    createLdkNodeWallet,
    DEFAULT_SHRINCS_TREE_DEPTH,
    ensureLdkNodeBackupExclusion,
    getDefaultElectrumServer,
    getDefaultPqP2pConfig,
    getLdkNodeBaseDirectory,
    getLdkNodeStoragePath,
    getNetworkType,
    isP2mrNetwork,
    startLdkNodeWallet
} from './LdkNodeUtils';

describe('LdkNodeUtils', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (Platform as any).OS = 'ios';
    });

    describe('getLdkNodeBaseDirectory', () => {
        it('returns the shared ldk-node directory under Documents', () => {
            expect(getLdkNodeBaseDirectory()).toEqual(
                '/mock/documents/ldk-node'
            );
        });
    });

    describe('getLdkNodeStoragePath', () => {
        it('returns the wallet directory under the shared base directory', () => {
            expect(getLdkNodeStoragePath('abc-123')).toEqual(
                '/mock/documents/ldk-node/abc-123'
            );
        });

        it.each(['', '..', '../victim', 'a/b'])(
            'throws for the invalid directory name %j',
            (nodeDir) => {
                expect(() => getLdkNodeStoragePath(nodeDir)).toThrow(
                    'Invalid node directory'
                );
            }
        );
    });

    describe('ensureLdkNodeBackupExclusion', () => {
        it('applies the iOS backup exclusion flag to the base directory', async () => {
            mockMkdir.mockResolvedValue(undefined);

            await ensureLdkNodeBackupExclusion();

            expect(mockMkdir).toHaveBeenCalledTimes(1);
            expect(mockMkdir).toHaveBeenCalledWith('/mock/documents/ldk-node', {
                NSURLIsExcludedFromBackupKey: true
            });
        });

        it('does nothing on Android', async () => {
            (Platform as any).OS = 'android';

            await ensureLdkNodeBackupExclusion();

            expect(mockMkdir).not.toHaveBeenCalled();
        });

        it('never throws when setting the flag fails', async () => {
            const warnSpy = jest
                .spyOn(console, 'warn')
                .mockImplementation(() => {});
            mockMkdir.mockRejectedValue(new Error('resource value failed'));

            await expect(
                ensureLdkNodeBackupExclusion()
            ).resolves.toBeUndefined();

            expect(warnSpy).toHaveBeenCalled();
            warnSpy.mockRestore();
        });
    });

    describe('createLdkNodeDirectory', () => {
        it('excludes the base directory and creates a missing wallet directory', async () => {
            mockMkdir.mockResolvedValue(undefined);
            mockExists.mockResolvedValue(false);

            const path = await createLdkNodeDirectory('abc-123');

            expect(path).toEqual('/mock/documents/ldk-node/abc-123');
            expect(mockMkdir).toHaveBeenCalledWith('/mock/documents/ldk-node', {
                NSURLIsExcludedFromBackupKey: true
            });
            expect(mockMkdir).toHaveBeenCalledWith(
                '/mock/documents/ldk-node/abc-123'
            );
        });

        it('still applies the exclusion when the wallet directory exists', async () => {
            mockMkdir.mockResolvedValue(undefined);
            mockExists.mockResolvedValue(true);

            const path = await createLdkNodeDirectory('abc-123');

            expect(path).toEqual('/mock/documents/ldk-node/abc-123');
            expect(mockMkdir).toHaveBeenCalledTimes(1);
            expect(mockMkdir).toHaveBeenCalledWith('/mock/documents/ldk-node', {
                NSURLIsExcludedFromBackupKey: true
            });
        });
    });

    describe('startLdkNodeWallet', () => {
        it('applies the backup exclusion before the node starts', async () => {
            const warnSpy = jest
                .spyOn(console, 'warn')
                .mockImplementation(() => {});
            mockMkdir.mockResolvedValue(undefined);
            // 'boom' doesn't match shouldRetry (LDK_NODE_NOT_INITIALIZED)
            // or the fee-rate branches, so start fails fast and rethrows
            mockStart.mockRejectedValue(new Error('boom'));

            await expect(
                startLdkNodeWallet({
                    nodeDir: 'abc-123',
                    seedMnemonic: 'x',
                    network: 'mainnet',
                    skipInit: true
                })
            ).rejects.toThrow('boom');

            expect(mockMkdir).toHaveBeenCalledWith('/mock/documents/ldk-node', {
                NSURLIsExcludedFromBackupKey: true
            });
            expect(mockMkdir.mock.invocationCallOrder[0]).toBeLessThan(
                mockStart.mock.invocationCallOrder[0]
            );
            warnSpy.mockRestore();
        });
    });

    describe('SHRINCSnet P2MR wallet preset', () => {
        beforeEach(() => {
            mockMkdir.mockResolvedValue(undefined);
            mockExists.mockResolvedValue(false);
            mockGenerateMnemonic.mockResolvedValue(
                'abandon '.repeat(11) + 'about'
            );
            mockMnemonicToSeed.mockResolvedValue('00'.repeat(64));
            mockDeriveVssKey.mockReturnValue({
                privateKey: new Uint8Array(32),
                publicKey: new Uint8Array(33)
            });
            mockInitializeNode.mockResolvedValue({});
        });

        it('maps shrincsnet to signet with Electrum and P2MR enabled', () => {
            expect(getNetworkType('shrincsnet')).toEqual('signet');
            expect(getDefaultElectrumServer('shrincsnet')).toEqual(
                'ssl://hashcover.space:50002'
            );
            expect(getDefaultElectrumServer('mainnet')).toBeUndefined();
            expect(isP2mrNetwork('shrincsnet')).toBe(true);
            expect(isP2mrNetwork('mainnet')).toBe(false);
            expect(getDefaultPqP2pConfig('shrincsnet')).toEqual({
                transportMode: 'pq_preferred_with_fallback',
                onionMode: 'pq_preferred'
            });
            expect(getDefaultPqP2pConfig('mainnet')).toBeUndefined();
            expect(getDefaultPqP2pConfig('mutinynet')).toBeUndefined();
            expect(getDefaultPqP2pConfig('signet')).toBeUndefined();
            expect(getDefaultPqP2pConfig('testnet')).toBeUndefined();
            expect(getDefaultPqP2pConfig('regtest')).toBeUndefined();
        });

        it('registers fresh local SHRINCS state only for newly generated wallets', async () => {
            await createLdkNodeWallet({
                nodeDir: 'shrincs-fresh',
                network: 'shrincsnet'
            });

            expect(mockInitializeNode).toHaveBeenCalledWith(
                expect.objectContaining({
                    network: 'signet',
                    electrumServerUrl: 'ssl://hashcover.space:50002',
                    esploraServerUrl: undefined,
                    p2mrWalletConfig: {
                        descriptorPolicy: 'double_protection',
                        defaultSpendPath: 'ecc',
                        shrincsTreeDepth: DEFAULT_SHRINCS_TREE_DEPTH,
                        registerFreshShrincsState: true
                    },
                    pqP2pConfig: {
                        transportMode: 'pq_preferred_with_fallback',
                        onionMode: 'pq_preferred'
                    }
                })
            );
        });

        it('omits P2MR and PQ P2P config on mainnet', async () => {
            await createLdkNodeWallet({
                nodeDir: 'mainnet-fresh',
                network: 'mainnet'
            });

            expect(mockInitializeNode).toHaveBeenCalledWith(
                expect.objectContaining({
                    network: 'bitcoin',
                    p2mrWalletConfig: undefined,
                    pqP2pConfig: undefined
                })
            );
        });

        it('leaves SHRINCS state unregistered (stateless fallback) when restoring a seed', async () => {
            await createLdkNodeWallet({
                nodeDir: 'shrincs-restore',
                seedMnemonic: 'abandon '.repeat(11) + 'about',
                network: 'shrincsnet'
            });

            expect(mockInitializeNode).toHaveBeenCalledWith(
                expect.objectContaining({
                    network: 'signet',
                    electrumServerUrl: 'ssl://hashcover.space:50002',
                    p2mrWalletConfig: {
                        descriptorPolicy: 'double_protection',
                        defaultSpendPath: 'ecc',
                        shrincsTreeDepth: DEFAULT_SHRINCS_TREE_DEPTH,
                        registerFreshShrincsState: false
                    }
                })
            );
        });

        it('restores persisted p2mrSpendMode (shrincs) when starting a SHRINCSnet wallet', async () => {
            mockExists.mockImplementation(
                async (path: string) => !path.endsWith('.restoring')
            );
            mockStart.mockResolvedValue(undefined);
            await startLdkNodeWallet({
                nodeDir: 'shrincs-persisted',
                seedMnemonic: 'abandon '.repeat(11) + 'about',
                network: 'shrincsnet',
                p2mrSpendMode: 'shrincs'
            });

            expect(mockInitializeNode).toHaveBeenCalledWith(
                expect.objectContaining({
                    network: 'signet',
                    p2mrWalletConfig: {
                        descriptorPolicy: 'double_protection',
                        defaultSpendPath: 'shrincs',
                        shrincsTreeDepth: DEFAULT_SHRINCS_TREE_DEPTH,
                        registerFreshShrincsState: false
                    }
                })
            );
        });
    });
});
