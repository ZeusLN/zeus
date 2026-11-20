jest.mock('uuid', () => ({ v4: jest.fn(() => 'new-dir') }));
jest.mock('./LndMobileUtils', () => ({
    createLndWallet: jest.fn(),
    stopLnd: jest.fn(),
    waitForRpcReady: jest.fn()
}));
jest.mock('./NeutrinoPeersUtils', () => ({
    optimizeNeutrinoPeers: jest.fn()
}));
jest.mock('./LdkNodeUtils', () => ({
    createLdkNodeWallet: jest.fn(),
    stopLdkNode: jest.fn(),
    DEFAULT_SCORER_URL: 'https://scores.zeusln.com/latest.bin'
}));
jest.mock('./LocaleUtils', () => ({
    localeString: (key: string) => key
}));
jest.mock('../stores/SettingsStore', () => ({
    getLspConfigForNetwork: jest.fn(),
    getTrustedZeroConfPeers: jest.fn()
}));

import { createOnboardingWallet } from './WalletCreationUtils';
import { createLndWallet, stopLnd, waitForRpcReady } from './LndMobileUtils';
import { optimizeNeutrinoPeers } from './NeutrinoPeersUtils';
import {
    createLdkNodeWallet,
    DEFAULT_SCORER_URL,
    stopLdkNode
} from './LdkNodeUtils';
import {
    getLspConfigForNetwork,
    getTrustedZeroConfPeers
} from '../stores/SettingsStore';

const mockedOptimizePeers = optimizeNeutrinoPeers as jest.Mock;
const mockedCreateLndWallet = createLndWallet as jest.Mock;
const mockedStopLnd = stopLnd as jest.Mock;
const mockedWaitForRpcReady = waitForRpcReady as jest.Mock;
const mockedCreateLdkNodeWallet = createLdkNodeWallet as jest.Mock;
const mockedStopLdkNode = stopLdkNode as jest.Mock;
const mockedGetLspConfig = getLspConfigForNetwork as jest.Mock;
const mockedGetTrustedPeers = getTrustedZeroConfPeers as jest.Mock;

// updateSettings applies a functional update to whatever the settings are
// when the queued write runs, like SettingsStore's queue does
const makeSettingsStore = (settings: any = {}) => {
    const store: any = {
        settings,
        justCreatedNodeDir: undefined,
        embeddedLndStarted: false,
        setConnectingStatus: jest.fn(),
        startNewRootSession: jest.fn(),
        updateSettings: jest.fn(async (update: any) => {
            const resolved =
                typeof update === 'function' ? update(store.settings) : update;
            store.settings = { ...store.settings, ...resolved };
            return store.settings;
        })
    };
    return store;
};

const makeParams = (settingsStore: any, overrides: any = {}) => ({
    settingsStore,
    enableCashu: true,
    clipboard: false,
    fiatEnabled: true,
    selectedCurrency: 'EUR',
    fiatRatesSource: 'Zeus',
    onChoosingPeers: jest.fn(),
    onCreatingWallet: jest.fn(),
    onError: jest.fn(),
    onSuccess: jest.fn(),
    ...overrides
});

const lndResponse = {
    wallet: { admin_macaroon: 'macaroon' },
    seed: { cipher_seed_mnemonic: ['abandon', 'ability'] },
    randomBase64: 'password'
};

const defaultLspConfig = {
    lsps1Pubkey:
        '031b301307574bbe9b9ac7b79cbe1700e31e544513eae0b5d7497483083f99e581',
    lsps1Host: '45.79.192.236:9735',
    defaultPubkey:
        '031b301307574bbe9b9ac7b79cbe1700e31e544513eae0b5d7497483083f99e581'
};

beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockedOptimizePeers.mockResolvedValue(undefined);
    mockedCreateLndWallet.mockResolvedValue(lndResponse);
    mockedCreateLdkNodeWallet.mockResolvedValue({ mnemonic: 'ldk words' });
    mockedStopLnd.mockResolvedValue(undefined);
    mockedWaitForRpcReady.mockResolvedValue(undefined);
    mockedStopLdkNode.mockResolvedValue(undefined);
    mockedGetLspConfig.mockReturnValue(defaultLspConfig);
    mockedGetTrustedPeers.mockReturnValue([defaultLspConfig.defaultPubkey]);
});

describe('createOnboardingWallet', () => {
    it('does nothing but report success when a wallet already exists', async () => {
        const settingsStore = makeSettingsStore({
            nodes: [{ implementation: 'lnd', host: 'existing' }]
        });
        const params = makeParams(settingsStore);

        await createOnboardingWallet(params);

        expect(params.onSuccess).toHaveBeenCalledTimes(1);
        expect(settingsStore.startNewRootSession).toHaveBeenCalledTimes(1);
        expect(settingsStore.updateSettings).not.toHaveBeenCalled();
        expect(mockedCreateLndWallet).not.toHaveBeenCalled();
        expect(mockedCreateLdkNodeWallet).not.toHaveBeenCalled();
        expect(settingsStore.settings.nodes).toEqual([
            { implementation: 'lnd', host: 'existing' }
        ]);
    });

    it('creates an embedded LND wallet and saves it with the onboarding choices', async () => {
        const settingsStore = makeSettingsStore({
            privacy: { defaultBlockExplorer: 'mempool.space' },
            ecash: { automaticallySweep: true }
        });
        const params = makeParams(settingsStore, {
            initialMintUrls: ['https://mint.example']
        });

        await createOnboardingWallet(params);

        expect(params.onChoosingPeers).toHaveBeenCalled();
        expect(params.onCreatingWallet).toHaveBeenCalled();
        expect(mockedCreateLndWallet).toHaveBeenCalledWith({
            lndDir: 'new-dir'
        });
        expect(settingsStore.settings).toEqual({
            nodes: [
                {
                    adminMacaroon: 'macaroon',
                    seedPhrase: ['abandon', 'ability'],
                    walletPassword: 'password',
                    embeddedLndNetwork: 'Mainnet',
                    implementation: 'embedded-lnd',
                    nickname: 'general.defaultNodeNickname',
                    lndDir: 'new-dir',
                    isSqlite: false
                }
            ],
            privacy: {
                defaultBlockExplorer: 'mempool.space',
                clipboard: false
            },
            fiatEnabled: true,
            fiat: 'EUR',
            fiatRatesSource: 'Zeus',
            ecash: {
                automaticallySweep: true,
                enableCashu: true,
                initialMintUrls: ['https://mint.example']
            }
        });
        expect(settingsStore.setConnectingStatus).toHaveBeenCalledWith(true);
        expect(settingsStore.startNewRootSession).not.toHaveBeenCalled();
        expect(params.onSuccess).toHaveBeenCalledTimes(1);
        expect(params.onError).not.toHaveBeenCalled();
        expect(mockedWaitForRpcReady).not.toHaveBeenCalled();
        expect(mockedStopLnd).not.toHaveBeenCalled();
        expect(settingsStore.justCreatedNodeDir).toBeUndefined();
    });

    it('creates an LDK Node wallet with mainnet LSP and scorer config and tells Wallet to skip re-init', async () => {
        const settingsStore = makeSettingsStore();
        const params = makeParams(settingsStore, {
            implementation: 'ldk-node'
        });

        await createOnboardingWallet(params);

        expect(params.onChoosingPeers).not.toHaveBeenCalled();
        expect(mockedOptimizePeers).not.toHaveBeenCalled();
        expect(mockedGetLspConfig).toHaveBeenCalledWith({}, 'mainnet');
        expect(mockedGetTrustedPeers).toHaveBeenCalledWith(defaultLspConfig);
        expect(mockedCreateLdkNodeWallet).toHaveBeenCalledWith({
            nodeDir: 'new-dir',
            network: 'mainnet',
            scorerUrl: DEFAULT_SCORER_URL,
            lsps1Config: {
                nodeId: defaultLspConfig.lsps1Pubkey,
                address: defaultLspConfig.lsps1Host,
                token: null
            },
            trustedPeers0conf: [defaultLspConfig.defaultPubkey]
        });
        expect(settingsStore.settings.nodes).toEqual([
            {
                implementation: 'ldk-node',
                ldkNetwork: 'mainnet',
                ldkNodeDir: 'new-dir',
                ldkMnemonic: 'ldk words',
                nickname: 'general.defaultNodeNickname'
            }
        ]);
        expect(settingsStore.justCreatedNodeDir).toBe('new-dir');
        expect(settingsStore.ldkNodeStarted).toBe(true);
        expect(settingsStore.setConnectingStatus).toHaveBeenCalledWith(true);
        expect(settingsStore.startNewRootSession).not.toHaveBeenCalled();
        expect(params.onSuccess).toHaveBeenCalledTimes(1);
    });

    it('forwards lsps1Token and omits lsps1Config when pubkey or host is missing', async () => {
        const settingsStore = makeSettingsStore({ lsps1Token: 'secret-token' });

        await createOnboardingWallet(
            makeParams(settingsStore, { implementation: 'ldk-node' })
        );

        expect(mockedCreateLdkNodeWallet).toHaveBeenLastCalledWith({
            nodeDir: 'new-dir',
            network: 'mainnet',
            scorerUrl: DEFAULT_SCORER_URL,
            lsps1Config: {
                nodeId: defaultLspConfig.lsps1Pubkey,
                address: defaultLspConfig.lsps1Host,
                token: 'secret-token'
            },
            trustedPeers0conf: [defaultLspConfig.defaultPubkey]
        });

        const emptyStore = makeSettingsStore();
        const partialLspConfig = {
            lsps1Pubkey: '',
            lsps1Host: '',
            defaultPubkey: defaultLspConfig.defaultPubkey
        };
        mockedGetLspConfig.mockReturnValueOnce(partialLspConfig);
        mockedGetTrustedPeers.mockReturnValueOnce([
            defaultLspConfig.defaultPubkey
        ]);

        await createOnboardingWallet(
            makeParams(emptyStore, { implementation: 'ldk-node' })
        );

        expect(mockedCreateLdkNodeWallet).toHaveBeenLastCalledWith({
            nodeDir: 'new-dir',
            network: 'mainnet',
            scorerUrl: DEFAULT_SCORER_URL,
            lsps1Config: undefined,
            trustedPeers0conf: [defaultLspConfig.defaultPubkey]
        });
    });

    it('leaves initialMintUrls unset when none were chosen', async () => {
        const settingsStore = makeSettingsStore({
            ecash: { initialMintUrls: ['https://kept.example'] }
        });

        await createOnboardingWallet(
            makeParams(settingsStore, { initialMintUrls: [] })
        );

        expect(settingsStore.settings.ecash.initialMintUrls).toEqual([
            'https://kept.example'
        ]);
    });

    // Wallet creation takes seconds; the settings write must merge into the
    // settings current when it runs, not a copy taken at the start (#4904)
    it.each(['embedded-lnd', 'ldk-node'])(
        'keeps privacy and ecash changes made while the %s wallet was created',
        async (implementation) => {
            const settingsStore = makeSettingsStore({
                privacy: { lurkerMode: false },
                ecash: { enableCashu: false }
            });
            const changeDuringCreation = () => {
                settingsStore.settings = {
                    ...settingsStore.settings,
                    privacy: { lurkerMode: true },
                    ecash: { enableCashu: false, automaticallySweep: true }
                };
            };
            mockedCreateLndWallet.mockImplementation(async () => {
                changeDuringCreation();
                return lndResponse;
            });
            mockedCreateLdkNodeWallet.mockImplementation(async () => {
                changeDuringCreation();
                return { mnemonic: 'ldk words' };
            });

            await createOnboardingWallet(
                makeParams(settingsStore, { implementation })
            );

            expect(settingsStore.settings.privacy).toEqual({
                lurkerMode: true,
                clipboard: false
            });
            expect(settingsStore.settings.ecash).toEqual({
                enableCashu: true,
                automaticallySweep: true
            });
        }
    );

    // SettingsStore queues writes, so one queued ahead of the onboarding
    // write lands after updateSettings is called but before it runs
    it.each(['embedded-lnd', 'ldk-node'])(
        'keeps a write queued ahead of the %s onboarding write',
        async (implementation) => {
            const settingsStore = makeSettingsStore({
                privacy: { lurkerMode: false },
                ecash: { enableCashu: false }
            });
            const apply = settingsStore.updateSettings.getMockImplementation();
            settingsStore.updateSettings.mockImplementation(
                async (update: any) => {
                    settingsStore.settings = {
                        ...settingsStore.settings,
                        privacy: { lurkerMode: true },
                        ecash: { enableCashu: false, automaticallySweep: true }
                    };
                    return apply(update);
                }
            );

            await createOnboardingWallet(
                makeParams(settingsStore, { implementation })
            );

            expect(settingsStore.settings.privacy).toEqual({
                lurkerMode: true,
                clipboard: false
            });
            expect(settingsStore.settings.ecash).toEqual({
                enableCashu: true,
                automaticallySweep: true
            });
        }
    );

    it.each(['embedded-lnd', 'ldk-node'])(
        'ignores a concurrent %s creation call until the first finishes',
        async (implementation) => {
            const settingsStore = makeSettingsStore();
            let finishCreate!: () => void;
            const createGate = new Promise<void>((resolve) => {
                finishCreate = resolve;
            });
            mockedCreateLndWallet.mockImplementation(async () => {
                await createGate;
                return lndResponse;
            });
            mockedCreateLdkNodeWallet.mockImplementation(async () => {
                await createGate;
                return { mnemonic: 'ldk words' };
            });
            const firstParams = makeParams(settingsStore, { implementation });
            const secondParams = makeParams(settingsStore, { implementation });

            const first = createOnboardingWallet(firstParams);
            const second = createOnboardingWallet(secondParams);
            await second;

            expect(secondParams.onChoosingPeers).not.toHaveBeenCalled();
            expect(secondParams.onCreatingWallet).not.toHaveBeenCalled();
            expect(secondParams.onSuccess).not.toHaveBeenCalled();
            expect(secondParams.onError).not.toHaveBeenCalled();

            finishCreate();
            await first;

            if (implementation === 'ldk-node') {
                expect(mockedCreateLdkNodeWallet).toHaveBeenCalledTimes(1);
                expect(mockedStopLdkNode).not.toHaveBeenCalled();
            } else {
                expect(mockedOptimizePeers).toHaveBeenCalledTimes(1);
                expect(mockedCreateLndWallet).toHaveBeenCalledTimes(1);
                expect(mockedStopLnd).not.toHaveBeenCalled();
            }
            expect(settingsStore.settings.nodes).toHaveLength(1);
            expect(firstParams.onSuccess).toHaveBeenCalledTimes(1);
            expect(firstParams.onError).not.toHaveBeenCalled();
        }
    );

    it('allows a retry after a failed creation clears the in-flight guard', async () => {
        mockedCreateLdkNodeWallet
            .mockRejectedValueOnce(new Error('transient'))
            .mockResolvedValueOnce({ mnemonic: 'ldk words' });
        const settingsStore = makeSettingsStore();
        const firstParams = makeParams(settingsStore, {
            implementation: 'ldk-node'
        });
        const retryParams = makeParams(settingsStore, {
            implementation: 'ldk-node'
        });

        await createOnboardingWallet(firstParams);
        expect(firstParams.onError).toHaveBeenCalledTimes(1);
        expect(firstParams.onSuccess).not.toHaveBeenCalled();

        await createOnboardingWallet(retryParams);
        expect(retryParams.onSuccess).toHaveBeenCalledTimes(1);
        expect(retryParams.onError).not.toHaveBeenCalled();
        expect(settingsStore.settings.nodes).toHaveLength(1);
    });

    describe('failures', () => {
        it('stops before creating a wallet when choosing peers fails', async () => {
            mockedOptimizePeers.mockRejectedValue(new Error('no peers'));
            const settingsStore = makeSettingsStore();
            const params = makeParams(settingsStore);

            await createOnboardingWallet(params);

            expect(params.onError).toHaveBeenCalledTimes(1);
            expect(params.onCreatingWallet).not.toHaveBeenCalled();
            expect(mockedCreateLndWallet).not.toHaveBeenCalled();
            expect(settingsStore.updateSettings).not.toHaveBeenCalled();
            expect(params.onSuccess).not.toHaveBeenCalled();
        });

        it('saves nothing when embedded LND creation throws', async () => {
            mockedCreateLndWallet.mockRejectedValue(new Error('boom'));
            const settingsStore = makeSettingsStore();
            const params = makeParams(settingsStore);

            await createOnboardingWallet(params);

            expect(params.onError).toHaveBeenCalledTimes(1);
            expect(settingsStore.updateSettings).not.toHaveBeenCalled();
            expect(settingsStore.setConnectingStatus).not.toHaveBeenCalled();
            expect(params.onSuccess).not.toHaveBeenCalled();
        });

        it('saves nothing and stops lnd when embedded LND returns no admin macaroon', async () => {
            const settingsStore = makeSettingsStore();
            mockedCreateLndWallet.mockImplementation(async () => {
                settingsStore.embeddedLndStarted = true;
                settingsStore.justCreatedNodeDir = 'new-dir';
                return {
                    ...lndResponse,
                    wallet: {}
                };
            });
            const params = makeParams(settingsStore);

            await createOnboardingWallet(params);

            expect(params.onError).toHaveBeenCalledTimes(1);
            expect(settingsStore.updateSettings).not.toHaveBeenCalled();
            expect(params.onSuccess).not.toHaveBeenCalled();
            expect(mockedWaitForRpcReady).not.toHaveBeenCalled();
            expect(mockedStopLnd).toHaveBeenCalledTimes(1);
            expect(settingsStore.justCreatedNodeDir).toBeUndefined();
        });

        it('keeps embeddedLndStarted set when lnd fails to stop after missing admin macaroon', async () => {
            const consoleError = jest
                .spyOn(console, 'error')
                .mockImplementation(() => {});
            const settingsStore = makeSettingsStore();
            mockedCreateLndWallet.mockImplementation(async () => {
                settingsStore.embeddedLndStarted = true;
                settingsStore.justCreatedNodeDir = 'new-dir';
                return {
                    ...lndResponse,
                    wallet: {}
                };
            });
            mockedStopLnd.mockImplementation(async () => {
                settingsStore.embeddedLndStarted = false;
                throw new Error('still running');
            });
            const params = makeParams(settingsStore);

            await expect(createOnboardingWallet(params)).resolves.toBe(
                undefined
            );

            expect(params.onError).toHaveBeenCalledTimes(1);
            expect(params.onSuccess).not.toHaveBeenCalled();
            expect(mockedWaitForRpcReady).not.toHaveBeenCalled();
            expect(settingsStore.justCreatedNodeDir).toBeUndefined();
            expect(settingsStore.embeddedLndStarted).toBe(true);
            consoleError.mockRestore();
        });

        it.each([
            ['throws', () => Promise.reject(new Error('boom'))],
            ['returns no mnemonic', () => Promise.resolve({})]
        ])(
            'saves nothing when LDK Node creation %s',
            async (_label, result) => {
                mockedCreateLdkNodeWallet.mockImplementation(result);
                const settingsStore = makeSettingsStore();
                const params = makeParams(settingsStore, {
                    implementation: 'ldk-node'
                });

                await createOnboardingWallet(params);

                expect(params.onError).toHaveBeenCalledTimes(1);
                expect(settingsStore.updateSettings).not.toHaveBeenCalled();
                expect(settingsStore.justCreatedNodeDir).toBeUndefined();
                expect(params.onSuccess).not.toHaveBeenCalled();
            }
        );

        it('reports an error, not success, when the LDK Node settings write fails', async () => {
            const consoleError = jest
                .spyOn(console, 'error')
                .mockImplementation(() => {});
            const settingsStore = makeSettingsStore();
            settingsStore.updateSettings.mockRejectedValue(new Error('disk'));
            const params = makeParams(settingsStore, {
                implementation: 'ldk-node'
            });

            await createOnboardingWallet(params);

            expect(params.onError).toHaveBeenCalledTimes(1);
            expect(params.onSuccess).not.toHaveBeenCalled();
            expect(settingsStore.justCreatedNodeDir).toBeUndefined();
            expect(mockedStopLdkNode).toHaveBeenCalledTimes(1);
            consoleError.mockRestore();
        });

        // Both onboarding callers await createOnboardingWallet without a
        // catch, so a rejection that escaped it left the spinner up (#5024)
        it('reports an error, not success, when the embedded LND settings write fails', async () => {
            const writeError = new Error('disk');
            const consoleError = jest
                .spyOn(console, 'error')
                .mockImplementation(() => {});
            const settingsStore = makeSettingsStore();
            settingsStore.updateSettings.mockRejectedValue(writeError);
            const params = makeParams(settingsStore);

            await expect(createOnboardingWallet(params)).resolves.toBe(
                undefined
            );

            expect(params.onError).toHaveBeenCalledTimes(1);
            expect(params.onSuccess).not.toHaveBeenCalled();
            expect(settingsStore.setConnectingStatus).not.toHaveBeenCalled();
            expect(mockedWaitForRpcReady).toHaveBeenCalledTimes(1);
            expect(mockedStopLnd).toHaveBeenCalledTimes(1);
            expect(
                mockedWaitForRpcReady.mock.invocationCallOrder[0]
            ).toBeLessThan(mockedStopLnd.mock.invocationCallOrder[0]);
            // The banner is generic, so the log is the only record of the cause
            expect(consoleError).toHaveBeenCalledWith(
                'createOnboardingWallet: settings write failed',
                writeError
            );
            consoleError.mockRestore();
        });

        // The refused and landed cases run against the real SettingsStore
        // in WalletCreationUtils.storage.test.ts
        it.each(['embedded-lnd', 'ldk-node'])(
            'reports an error when the %s settings write resolves without applying the update',
            async (implementation) => {
                const settingsStore = makeSettingsStore();
                settingsStore.updateSettings.mockResolvedValue({});
                const params = makeParams(settingsStore, { implementation });

                await createOnboardingWallet(params);

                expect(params.onError).toHaveBeenCalledTimes(1);
                expect(params.onSuccess).not.toHaveBeenCalled();
                expect(
                    settingsStore.setConnectingStatus
                ).not.toHaveBeenCalled();
            }
        );

        it('still reports the error and keeps embeddedLndStarted set when lnd fails to stop after a failed write', async () => {
            const consoleError = jest
                .spyOn(console, 'error')
                .mockImplementation(() => {});
            const settingsStore = makeSettingsStore();
            settingsStore.updateSettings.mockRejectedValue(new Error('disk'));
            mockedCreateLndWallet.mockImplementation(async () => {
                settingsStore.embeddedLndStarted = true;
                settingsStore.justCreatedNodeDir = 'new-dir';
                return lndResponse;
            });
            // stopLnd clears embeddedLndStarted before its shutdown poll
            mockedStopLnd.mockImplementation(async () => {
                settingsStore.embeddedLndStarted = false;
                throw new Error('still running');
            });
            const params = makeParams(settingsStore);

            await expect(createOnboardingWallet(params)).resolves.toBe(
                undefined
            );

            expect(params.onError).toHaveBeenCalledTimes(1);
            expect(params.onSuccess).not.toHaveBeenCalled();
            expect(settingsStore.justCreatedNodeDir).toBeUndefined();
            expect(settingsStore.embeddedLndStarted).toBe(true);
            consoleError.mockRestore();
        });

        it('keeps embeddedLndStarted set when lnd fails to stop after adding to stored wallets', async () => {
            const consoleError = jest
                .spyOn(console, 'error')
                .mockImplementation(() => {});
            const settingsStore = makeSettingsStore();
            const apply = settingsStore.updateSettings.getMockImplementation();
            settingsStore.updateSettings.mockImplementation(
                async (update: any) => {
                    settingsStore.settings = {
                        nodes: [{ implementation: 'lnd', host: 'existing' }]
                    };
                    return apply(update);
                }
            );
            mockedCreateLndWallet.mockImplementation(async () => {
                settingsStore.embeddedLndStarted = true;
                settingsStore.justCreatedNodeDir = 'new-dir';
                return lndResponse;
            });
            mockedStopLnd.mockImplementation(async () => {
                settingsStore.embeddedLndStarted = false;
                throw new Error('still running');
            });
            const params = makeParams(settingsStore);

            await expect(createOnboardingWallet(params)).resolves.toBe(
                undefined
            );

            expect(params.onSuccess).toHaveBeenCalledTimes(1);
            expect(params.onError).not.toHaveBeenCalled();
            expect(settingsStore.justCreatedNodeDir).toBeUndefined();
            expect(settingsStore.embeddedLndStarted).toBe(true);
            expect(settingsStore.startNewRootSession).toHaveBeenCalledTimes(1);
            consoleError.mockRestore();
        });

        it('still calls stopLnd and reports the error when waitForRpcReady rejects after a failed write', async () => {
            const consoleError = jest
                .spyOn(console, 'error')
                .mockImplementation(() => {});
            const settingsStore = makeSettingsStore();
            settingsStore.updateSettings.mockRejectedValue(new Error('disk'));
            mockedCreateLndWallet.mockImplementation(async () => {
                settingsStore.embeddedLndStarted = true;
                settingsStore.justCreatedNodeDir = 'new-dir';
                return lndResponse;
            });
            mockedWaitForRpcReady.mockRejectedValue(new Error('rpc timeout'));
            const params = makeParams(settingsStore);

            await expect(createOnboardingWallet(params)).resolves.toBe(
                undefined
            );

            expect(params.onError).toHaveBeenCalledTimes(1);
            expect(params.onSuccess).not.toHaveBeenCalled();
            expect(mockedWaitForRpcReady).toHaveBeenCalledTimes(1);
            expect(mockedStopLnd).toHaveBeenCalledTimes(1);
            expect(settingsStore.justCreatedNodeDir).toBeUndefined();
            consoleError.mockRestore();
        });
    });
});
