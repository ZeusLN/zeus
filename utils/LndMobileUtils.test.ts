jest.mock('react-native', () => {
    const actual = jest.requireActual('react-native');
    return {
        Alert: actual.Alert,
        DeviceEventEmitter: actual.DeviceEventEmitter,
        NativeEventEmitter: actual.NativeEventEmitter,
        NativeModules: actual.NativeModules,
        Platform: { ...actual.Platform, OS: 'android' }
    };
});
jest.mock('react-native-device-info', () => ({
    getTotalMemory: jest.fn().mockResolvedValue(8000000000)
}));

// Both randomness APIs use the same fixture so these behavior tests survive
// replacing react-native-securerandom with crypto.getRandomValues (#4099).
// Keep the old module virtual so the tests also run after it is uninstalled.
jest.mock(
    'react-native-securerandom',
    () => ({
        generateSecureRandom: async (length: number) => mockRandomBytes(length)
    }),
    { virtual: true }
);
jest.mock('../lndmobile/log', () => () => ({
    d: jest.fn(),
    i: jest.fn(),
    w: jest.fn(),
    e: jest.fn()
}));
jest.mock('../lndmobile/index', () => ({
    ELndMobileStatusCodes: { STATUS_PROCESS_STARTED: 2 },
    gossipSync: jest.fn(),
    cancelGossipSync: jest.fn()
}));
jest.mock('../lndmobile/LndMobileInjection', () => ({
    index: {
        writeConfig: jest.fn().mockResolvedValue(undefined),
        initialize: jest.fn().mockResolvedValue(undefined),
        startLnd: jest.fn().mockResolvedValue(undefined),
        stopLnd: jest.fn(),
        checkStatus: jest.fn().mockResolvedValue(0),
        subscribeState: jest.fn(),
        decodeState: jest.fn(),
        getInfo: jest.fn()
    },
    wallet: {
        genSeed: jest.fn(),
        initWallet: jest.fn(async () => mockWallet),
        unlockWallet: jest.fn()
    }
}));
jest.mock('../stores/Stores', () => ({
    settingsStore: {
        settings: { neutrinoPeersMainnet: [] },
        embeddedLndStarted: false,
        justCreatedNodeDir: undefined as string | undefined
    },
    syncStore: {}
}));
jest.mock('../stores/SettingsStore', () => ({
    DEFAULT_NEUTRINO_PEERS_MAINNET: [],
    SECONDARY_NEUTRINO_PEERS_MAINNET: [],
    DEFAULT_NEUTRINO_PEERS_TESTNET: [],
    DEFAULT_FEE_ESTIMATOR: 'https://example.com/fees',
    DEFAULT_SPEEDLOADER: 'https://example.com/graph'
}));
jest.mock('./LocaleUtils', () => ({ localeString: (key: string) => key }));
jest.mock('./ChannelMigrationUtils', () => ({ importChannelDb: jest.fn() }));
jest.mock('./SleepUtils', () => ({
    ...jest.requireActual('./SleepUtils'),
    sleep: jest.fn().mockResolvedValue(undefined)
}));

import { NativeModules } from 'react-native';
import { cancelGossipSync, gossipSync } from '../lndmobile/index';
import lndMobile from '../lndmobile/LndMobileInjection';
import { lnrpc } from '../proto/lightning';
import { settingsStore, syncStore } from '../stores/Stores';
import { isLndError, LndErrorCode } from './LndMobileErrors';
import {
    checkLndStreamErrorResponse,
    createLndWallet,
    deleteLndWallet,
    deleteNeutrinoFiles,
    expressGraphSync,
    initializeLnd,
    LndMobileEventEmitter,
    startLnd
} from './LndMobileUtils';

const mockRandomBytes = jest.fn<Uint8Array, [number]>();
const entropy = Uint8Array.from(
    Buffer.from(
        '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d80ff',
        'hex'
    )
);
const password = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdgP8=';
const seed = new lnrpc.GenSeedResponse({
    cipher_seed_mnemonic: Array(24).fill('abandon')
});
const mockWallet = new lnrpc.InitWalletResponse({
    admin_macaroon: Uint8Array.of(1, 2, 3)
});

describe('createLndWallet password generation', () => {
    const originalCrypto = Object.getOwnPropertyDescriptor(
        globalThis,
        'crypto'
    );

    beforeEach(() => {
        jest.clearAllMocks();
        mockRandomBytes.mockReset().mockReturnValue(entropy.slice());
        settingsStore.embeddedLndStarted = false;
        settingsStore.justCreatedNodeDir = undefined;

        Object.defineProperty(globalThis, 'crypto', {
            configurable: true,
            value: {
                getRandomValues: (array: Uint8Array) => {
                    expect(array).toBeInstanceOf(Uint8Array);
                    array.set(mockRandomBytes(array.byteLength));
                    return array;
                }
            }
        });
        jest.mocked(lndMobile.wallet.genSeed).mockResolvedValue(seed);
        jest.mocked(lndMobile.index.decodeState).mockReturnValue(
            new lnrpc.SubscribeStateResponse({
                state: lnrpc.WalletState.NON_EXISTING
            })
        );
        jest.mocked(lndMobile.index.subscribeState).mockImplementation(
            async () => {
                LndMobileEventEmitter.emit('SubscribeState', { data: '' });
                return '';
            }
        );
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => {
        LndMobileEventEmitter.removeAllListeners('SubscribeState');
        jest.restoreAllMocks();
        if (originalCrypto) {
            Object.defineProperty(globalThis, 'crypto', originalCrypto);
        } else {
            Reflect.deleteProperty(globalThis, 'crypto');
        }
    });

    it('passes all 32 random bytes as a Base64 password and returns that password', async () => {
        const result = await createLndWallet({ lndDir: 'new-wallet' });

        expect(mockRandomBytes).toHaveBeenCalledTimes(1);
        expect(mockRandomBytes).toHaveBeenCalledWith(32);
        expect(lndMobile.wallet.initWallet).toHaveBeenCalledTimes(1);
        expect(lndMobile.wallet.initWallet).toHaveBeenCalledWith(
            seed.cipher_seed_mnemonic,
            password,
            undefined,
            undefined,
            undefined
        );
        expect(result).toEqual({
            wallet: mockWallet,
            seed,
            randomBase64: password
        });
    });

    it('records which wallet the running node was created for', async () => {
        await createLndWallet({ lndDir: 'new-wallet' });

        expect(settingsStore.embeddedLndStarted).toBe(true);
        expect(settingsStore.justCreatedNodeDir).toBe('new-wallet');
    });

    it('requests fresh entropy for each wallet instead of reusing a password', async () => {
        mockRandomBytes
            .mockReturnValueOnce(entropy.slice())
            .mockReturnValueOnce(entropy.slice().reverse());

        const first = await createLndWallet({ lndDir: 'first-wallet' });
        const second = await createLndWallet({ lndDir: 'second-wallet' });

        expect(mockRandomBytes.mock.calls).toEqual([[32], [32]]);
        expect(first.randomBase64).toBe(password);
        expect(second.randomBase64).toBe(
            '/4AdHBsaGRgXFhUUExIREA8ODQwLCgkIBwYFBAMCAQA='
        );
        expect(lndMobile.wallet.initWallet).toHaveBeenNthCalledWith(
            2,
            seed.cipher_seed_mnemonic,
            second.randomBase64,
            undefined,
            undefined,
            undefined
        );
    });

    it.each([undefined, 'aezeed-passphrase'])(
        'generates a new encryption password during recovery (seed passphrase: %s)',
        async (walletPassphrase) => {
            const seedMnemonic = Array(24).fill('ability').join(' ');
            const channelBackupsBase64 = 'AQID';
            const result = await createLndWallet({
                lndDir: 'restored-wallet',
                seedMnemonic,
                walletPassphrase,
                channelBackupsBase64
            });

            expect(lndMobile.wallet.genSeed).not.toHaveBeenCalled();
            expect(mockRandomBytes).toHaveBeenCalledTimes(1);
            expect(mockRandomBytes).toHaveBeenCalledWith(32);
            expect(lndMobile.wallet.initWallet).toHaveBeenCalledWith(
                seedMnemonic.split(' '),
                password,
                500,
                channelBackupsBase64,
                walletPassphrase
            );
            expect(result.randomBase64).toBe(password);
        }
    );

    it.each([
        { flow: 'creation', seedMnemonic: undefined },
        { flow: 'recovery', seedMnemonic: Array(24).fill('ability').join(' ') }
    ])(
        'does not initialize a wallet when randomness fails during $flow',
        async ({ seedMnemonic }) => {
            const error = new Error('Secure randomness unavailable');
            mockRandomBytes.mockImplementation(() => {
                throw error;
            });

            await expect(
                createLndWallet({ lndDir: 'failed-wallet', seedMnemonic })
            ).rejects.toBe(error);

            expect(mockRandomBytes).toHaveBeenCalledTimes(1);
            expect(lndMobile.wallet.initWallet).not.toHaveBeenCalled();
            expect(settingsStore.embeddedLndStarted).toBe(false);
            expect(settingsStore.justCreatedNodeDir).toBeUndefined();
        }
    );
});

describe('checkLndStreamErrorResponse', () => {
    it('keeps the gRPC code name on the returned error', () => {
        const error = checkLndStreamErrorResponse('RouterSendPaymentV2', {
            error_code: 'AlreadyExists',
            error_desc: 'invoice is already paid'
        }) as Error;

        expect(error.message).toBe('invoice is already paid');
        expect((error as any).grpcCode).toBe('AlreadyExists');
    });

    it('returns null for a data event', () => {
        expect(
            checkLndStreamErrorResponse('RouterSendPaymentV2', { data: 'AA==' })
        ).toBeNull();
    });
});

describe('deleteLndWallet', () => {
    const deleteLndDirectory = jest.fn();

    beforeEach(() => {
        jest.clearAllMocks();
        deleteLndDirectory.mockReset().mockResolvedValue(null);
        (NativeModules as any).LndMobileTools = { deleteLndDirectory };
    });

    afterEach(() => {
        delete (NativeModules as any).LndMobileTools;
    });

    it.each(['lnd', '0b7d5a8e-3c1f-4f2a-9e6d-2a1b3c4d5e6f'])(
        'stops LND and deletes %j',
        async (lndDir) => {
            await expect(deleteLndWallet(lndDir)).resolves.toBe(true);

            expect(lndMobile.index.checkStatus).toHaveBeenCalledTimes(1);
            expect(deleteLndDirectory).toHaveBeenCalledWith(lndDir);
        }
    );

    it.each(['', '..', '../victim', 'lnd/..', '/data'])(
        'refuses %j without stopping LND or deleting anything',
        async (lndDir) => {
            await expect(deleteLndWallet(lndDir)).resolves.toBe(false);

            expect(lndMobile.index.checkStatus).not.toHaveBeenCalled();
            expect(deleteLndDirectory).not.toHaveBeenCalled();
        }
    );

    it('returns false when the native delete rejects', async () => {
        deleteLndDirectory.mockRejectedValue(new Error('io error'));

        await expect(deleteLndWallet('lnd')).resolves.toBe(false);
    });
});

describe('embedded LND start with an invalid lndDir', () => {
    const invalidDirs = ['', '.', '..', '../victim', 'x/..', 'lnd\n'];
    const repairGraphDb = jest.fn();
    const resetGraphDb = jest.fn();
    const DEBUG_deleteNeutrinoFiles = jest.fn();

    beforeEach(() => {
        jest.clearAllMocks();
        repairGraphDb.mockReset().mockResolvedValue('noop');
        resetGraphDb.mockReset().mockResolvedValue('noop');
        DEBUG_deleteNeutrinoFiles.mockReset().mockResolvedValue(true);
        (NativeModules as any).LndMobileTools = {
            repairGraphDb,
            resetGraphDb,
            DEBUG_deleteNeutrinoFiles
        };
        (settingsStore as any).embeddedLndStarted = false;
    });

    afterEach(() => {
        delete (NativeModules as any).LndMobileTools;
        delete (settingsStore as any).lndDir;
        delete (settingsStore as any).isSqlite;
        delete (settingsStore.settings as any).resetExpressGraphSyncOnStartup;
    });

    it('initializeLnd writes the config and repairs the graph for a valid dir', async () => {
        await initializeLnd({ lndDir: 'lnd', isSqlite: true });

        expect(lndMobile.index.writeConfig).toHaveBeenCalledWith(
            expect.objectContaining({ lndDir: 'lnd' })
        );
        expect(repairGraphDb).toHaveBeenCalledWith('lnd', 'mainnet');
        expect(lndMobile.index.initialize).toHaveBeenCalledTimes(1);
    });

    it.each([
        [false, true, false, 'neutrino.connect=main'],
        [false, false, true, 'neutrino.addpeer=main'],
        [true, false, true, 'neutrino.connect=test'],
        [true, true, false, 'neutrino.addpeer=test']
    ])(
        'writes the peers by the active network flag (testnet %s, mainnet flag %s, testnet flag %s)',
        async (isTestnet, mainnet, testnet, line) => {
            const original = { ...(settingsStore.settings as any) };
            Object.assign(settingsStore.settings as any, {
                neutrinoPeersMainnet: ['main'],
                neutrinoPeersTestnet: ['test'],
                dontAllowOtherPeersMainnet: mainnet,
                dontAllowOtherPeersTestnet: testnet
            });
            try {
                await initializeLnd({
                    lndDir: 'lnd',
                    isSqlite: true,
                    isTestnet
                });

                expect(lndMobile.index.writeConfig).toHaveBeenCalledWith(
                    expect.objectContaining({
                        config: expect.stringContaining(line)
                    })
                );
            } finally {
                (settingsStore as any).settings = original;
            }
        }
    );

    it.each(invalidDirs)(
        'initializeLnd refuses %j before touching native files',
        async (lndDir) => {
            await expect(
                initializeLnd({ lndDir, isSqlite: true })
            ).rejects.toThrow('Invalid node directory');

            expect(lndMobile.index.writeConfig).not.toHaveBeenCalled();
            expect(repairGraphDb).not.toHaveBeenCalled();
            expect(lndMobile.index.initialize).not.toHaveBeenCalled();
        }
    );

    it.each(invalidDirs)(
        'startLnd refuses %j without starting LND',
        async (lndDir) => {
            await expect(
                startLnd({
                    lndDir,
                    walletPassword: 'password',
                    isTorEnabled: false,
                    isTestnet: false
                })
            ).rejects.toThrow('Invalid node directory');

            expect(lndMobile.index.startLnd).not.toHaveBeenCalled();
            expect(settingsStore.embeddedLndStarted).toBe(false);
        }
    );

    it.each(invalidDirs)(
        'createLndWallet refuses %j before writing the config',
        async (lndDir) => {
            await expect(createLndWallet({ lndDir })).rejects.toThrow(
                'Invalid node directory'
            );

            expect(lndMobile.index.writeConfig).not.toHaveBeenCalled();
            expect(lndMobile.index.startLnd).not.toHaveBeenCalled();
        }
    );

    it.each(invalidDirs.filter((lndDir) => lndDir !== ''))(
        'expressGraphSync refuses a stored lndDir of %j before resetting the graph',
        async (lndDir) => {
            Object.assign(settingsStore, { lndDir, isSqlite: true });
            (settingsStore.settings as any).resetExpressGraphSyncOnStartup =
                true;

            await expect(expressGraphSync()).rejects.toThrow(
                'Invalid node directory'
            );

            expect(resetGraphDb).not.toHaveBeenCalled();
        }
    );

    it('deleteNeutrinoFiles deletes the files for a valid dir', async () => {
        await deleteNeutrinoFiles('lnd', 'mainnet', true);

        expect(DEBUG_deleteNeutrinoFiles).toHaveBeenCalledWith(
            'lnd',
            'mainnet',
            true
        );
    });

    it.each(invalidDirs)(
        'deleteNeutrinoFiles refuses %j without deleting anything',
        async (lndDir) => {
            await expect(
                deleteNeutrinoFiles(lndDir, 'mainnet', true)
            ).rejects.toThrow('Invalid node directory');

            expect(DEBUG_deleteNeutrinoFiles).not.toHaveBeenCalled();
        }
    );
});

describe('startLnd while another LND cannot be stopped', () => {
    const startArgs = {
        lndDir: 'selected-wallet',
        walletPassword: password,
        isTorEnabled: false,
        isTestnet: false
    };
    const originalLndMobileTools = NativeModules.LndMobileTools;

    beforeEach(() => {
        jest.clearAllMocks();
        NativeModules.LndMobileTools = {
            killLnd: jest.fn().mockResolvedValue(true)
        } as any;
        // LND refuses StopDaemon during a recovery rescan and killLnd only
        // clears the native "started" flag
        jest.mocked(lndMobile.index.stopLnd).mockRejectedValue(
            new Error(
                'wallet recovery in progress, cannot shut down, please wait until rescan finishes'
            )
        );
        jest.mocked(lndMobile.index.checkStatus).mockResolvedValue(1);
    });

    afterEach(() => {
        jest.mocked(lndMobile.index.startLnd)
            .mockReset()
            .mockResolvedValue(undefined as any);
        NativeModules.LndMobileTools = originalLndMobileTools;
    });

    it('fails instead of attaching to the running LND when every attempt is answered "already started"', async () => {
        jest.mocked(lndMobile.index.startLnd).mockRejectedValue(
            new Error('lnd already started')
        );

        const error = await startLnd(startArgs).catch((e) => e);

        expect(isLndError(error, LndErrorCode.LND_START_FAILED)).toBe(true);
        expect(lndMobile.index.startLnd).toHaveBeenCalledTimes(11);
        expect(lndMobile.index.subscribeState).not.toHaveBeenCalled();
    });

    it('still fails when every attempt is answered with another error', async () => {
        jest.mocked(lndMobile.index.startLnd).mockRejectedValue(
            new Error('unable to start')
        );

        const error = await startLnd(startArgs).catch((e) => e);

        expect(isLndError(error, LndErrorCode.LND_START_FAILED)).toBe(true);
        expect(lndMobile.index.startLnd).toHaveBeenCalledTimes(11);
        expect(lndMobile.index.subscribeState).not.toHaveBeenCalled();
    });
});

describe('startLnd progress', () => {
    const startArgs = {
        lndDir: 'selected-wallet',
        walletPassword: password,
        isTorEnabled: false,
        isTestnet: false
    };

    // Emit lnd's states for an unlock in order, as the native stream does
    const emitStates = (states: lnrpc.WalletState[]) => {
        jest.mocked(lndMobile.index.decodeState).mockImplementation(
            (data: string) =>
                new lnrpc.SubscribeStateResponse({
                    state: states[Number(data)]
                })
        );
        jest.mocked(lndMobile.index.subscribeState).mockImplementation(
            async () => {
                for (let i = 0; i < states.length; i++) {
                    LndMobileEventEmitter.emit('SubscribeState', {
                        data: String(i)
                    });
                    // let the async state handler run before the next state
                    await new Promise((resolve) => setImmediate(resolve));
                }
                return '';
            }
        );
    };

    beforeEach(() => {
        jest.clearAllMocks();
        jest.mocked(lndMobile.index.startLnd).mockResolvedValue(
            undefined as any
        );
        jest.mocked(lndMobile.wallet.unlockWallet).mockResolvedValue(undefined);
        jest.mocked(lndMobile.index.getInfo).mockResolvedValue({
            identity_pubkey: 'pubkey'
        } as any);
        // skip startSyncing, which the store mock doesn't provide
        (syncStore as any).isSyncing = true;
        emitStates([
            lnrpc.WalletState.LOCKED,
            lnrpc.WalletState.UNLOCKED,
            lnrpc.WalletState.RPC_ACTIVE
        ]);
    });

    afterEach(() => {
        LndMobileEventEmitter.removeAllListeners('SubscribeState');
        (syncStore as any).isSyncing = undefined;
    });

    it('reports unlocking, then waiting for RPC', async () => {
        const onProgress = jest.fn();

        await startLnd({ ...startArgs, onProgress });

        expect(lndMobile.wallet.unlockWallet).toHaveBeenCalledWith(password);
        expect(onProgress.mock.calls.map(([phase]) => phase)).toEqual([
            'unlocking',
            'waitingForRpc',
            'waitingForRpc'
        ]);
    });

    it('still starts when onProgress throws', async () => {
        const onProgress = jest.fn(() => {
            throw new Error('setState after unmount');
        });

        await expect(
            startLnd({ ...startArgs, onProgress })
        ).resolves.toBeUndefined();
        expect(lndMobile.index.getInfo).toHaveBeenCalled();
    });
});

describe('expressGraphSync reset completion', () => {
    const DEBUG_deleteSpeedloaderLastrunFile = jest.fn();
    const DEBUG_deleteSpeedloaderDgraphDirectory = jest.fn();
    const resetGraphDb = jest.fn();
    let resolveSyncEnd: (() => void) | undefined;

    beforeEach(() => {
        jest.clearAllMocks();
        jest.spyOn(console, 'log').mockImplementation(() => {});
        resolveSyncEnd = undefined;
        DEBUG_deleteSpeedloaderLastrunFile.mockReset().mockResolvedValue(true);
        DEBUG_deleteSpeedloaderDgraphDirectory.mockReset().mockResolvedValue(
            null
        );
        resetGraphDb.mockReset().mockResolvedValue('reset');
        jest.mocked(gossipSync).mockReset().mockResolvedValue({ data: 'ok' });
        jest.mocked(cancelGossipSync).mockReset();

        (NativeModules as any).LndMobileTools = {
            DEBUG_deleteSpeedloaderLastrunFile,
            DEBUG_deleteSpeedloaderDgraphDirectory,
            resetGraphDb
        };
        Object.assign(settingsStore, {
            lndDir: 'lnd',
            isSqlite: true,
            embeddedLndNetwork: 'Mainnet'
        });
        (settingsStore.settings as any).resetExpressGraphSyncOnStartup = true;

        (syncStore as any).setExpressGraphSyncStatus = jest.fn(
            (syncing: boolean) => {
                if (!syncing) {
                    resolveSyncEnd?.();
                }
            }
        );
        (syncStore as any).waitForExpressGraphSyncEnd = jest.fn(
            () =>
                new Promise<void>((resolve) => {
                    resolveSyncEnd = resolve;
                })
        );
    });

    afterEach(() => {
        jest.restoreAllMocks();
        delete (NativeModules as any).LndMobileTools;
        delete (settingsStore as any).lndDir;
        delete (settingsStore as any).isSqlite;
        delete (settingsStore as any).embeddedLndNetwork;
        delete (settingsStore.settings as any).resetExpressGraphSyncOnStartup;
        delete (syncStore as any).setExpressGraphSyncStatus;
        delete (syncStore as any).waitForExpressGraphSyncEnd;
    });

    it('reports resetCompleted when the graph reset succeeds', async () => {
        await expect(expressGraphSync()).resolves.toEqual({
            resetFailed: false,
            resetCompleted: true
        });
    });

    it('reports resetCompleted false when resetGraphDb fails', async () => {
        resetGraphDb.mockRejectedValueOnce(new Error('db locked'));

        await expect(expressGraphSync()).resolves.toEqual({
            resetFailed: true,
            resetCompleted: false
        });
    });

    it('reports resetCompleted false when skipped while resetGraphDb is still pending', async () => {
        let rejectReset!: (err: Error) => void;
        resetGraphDb.mockImplementationOnce(
            () =>
                new Promise((_resolve, reject) => {
                    rejectReset = reject;
                })
        );

        const syncPromise = expressGraphSync();
        await new Promise((resolve) => setImmediate(resolve));
        expect(resetGraphDb).toHaveBeenCalledTimes(1);

        // User taps Skip before the native SQL graph reset settles
        resolveSyncEnd?.();
        await expect(syncPromise).resolves.toEqual({
            resetFailed: false,
            resetCompleted: false
        });

        rejectReset(new Error('db busy'));
        await new Promise((resolve) => setImmediate(resolve));
        expect(gossipSync).not.toHaveBeenCalled();
    });

    it('reports resetCompleted true when skipped after the graph reset already finished', async () => {
        jest.mocked(gossipSync).mockImplementationOnce(
            () => new Promise<{ data: string }>(() => {})
        );

        const syncPromise = expressGraphSync();
        await new Promise((resolve) => setImmediate(resolve));
        expect(resetGraphDb).toHaveBeenCalledTimes(1);
        expect(gossipSync).toHaveBeenCalledTimes(1);

        // User taps Skip during gossipSync after resetGraphDb succeeded
        resolveSyncEnd?.();
        await expect(syncPromise).resolves.toEqual({
            resetFailed: false,
            resetCompleted: true
        });
        expect(cancelGossipSync).toHaveBeenCalledTimes(1);
    });

    it('does not start dgraph cleanup or resetGraphDb when skipped during lastrun deletion', async () => {
        let resolveLastrun!: (value: boolean) => void;
        DEBUG_deleteSpeedloaderLastrunFile.mockImplementationOnce(
            () =>
                new Promise<boolean>((resolve) => {
                    resolveLastrun = resolve;
                })
        );

        const syncPromise = expressGraphSync();
        await new Promise((resolve) => setImmediate(resolve));
        expect(DEBUG_deleteSpeedloaderLastrunFile).toHaveBeenCalledTimes(1);
        expect(DEBUG_deleteSpeedloaderDgraphDirectory).not.toHaveBeenCalled();

        resolveSyncEnd?.();
        await expect(syncPromise).resolves.toEqual({
            resetFailed: false,
            resetCompleted: false
        });

        resolveLastrun(true);
        await new Promise((resolve) => setImmediate(resolve));
        expect(DEBUG_deleteSpeedloaderDgraphDirectory).not.toHaveBeenCalled();
        expect(resetGraphDb).not.toHaveBeenCalled();
        expect(gossipSync).not.toHaveBeenCalled();
    });

    it('does not start resetGraphDb when skipped during dgraph deletion', async () => {
        let resolveDgraph!: (value: null) => void;
        DEBUG_deleteSpeedloaderDgraphDirectory.mockImplementationOnce(
            () =>
                new Promise<null>((resolve) => {
                    resolveDgraph = resolve;
                })
        );

        const syncPromise = expressGraphSync();
        await new Promise((resolve) => setImmediate(resolve));
        expect(DEBUG_deleteSpeedloaderLastrunFile).toHaveBeenCalledTimes(1);
        expect(DEBUG_deleteSpeedloaderDgraphDirectory).toHaveBeenCalledTimes(1);
        expect(resetGraphDb).not.toHaveBeenCalled();

        resolveSyncEnd?.();
        await expect(syncPromise).resolves.toEqual({
            resetFailed: false,
            resetCompleted: false
        });

        resolveDgraph(null);
        await new Promise((resolve) => setImmediate(resolve));
        expect(resetGraphDb).not.toHaveBeenCalled();
        expect(gossipSync).not.toHaveBeenCalled();
    });

    it('still deletes dgraph and reports failure when lastrun deletion fails on non-SQLite wallet', async () => {
        (settingsStore as any).isSqlite = false;
        DEBUG_deleteSpeedloaderLastrunFile.mockRejectedValueOnce(
            new Error('EACCES: permission denied')
        );

        await expect(expressGraphSync()).resolves.toEqual({
            resetFailed: true,
            resetCompleted: false
        });
        expect(DEBUG_deleteSpeedloaderDgraphDirectory).toHaveBeenCalledTimes(1);
    });

    it('reports failure when dgraph deletion fails on non-SQLite wallet', async () => {
        (settingsStore as any).isSqlite = false;
        DEBUG_deleteSpeedloaderDgraphDirectory.mockRejectedValueOnce(
            new Error('EACCES: permission denied')
        );

        await expect(expressGraphSync()).resolves.toEqual({
            resetFailed: true,
            resetCompleted: false
        });
        expect(DEBUG_deleteSpeedloaderLastrunFile).toHaveBeenCalledTimes(1);
    });

    it('treats already-absent speedloader files as successful no-ops on non-SQLite wallet', async () => {
        (settingsStore as any).isSqlite = false;
        DEBUG_deleteSpeedloaderLastrunFile.mockResolvedValueOnce(false);
        DEBUG_deleteSpeedloaderDgraphDirectory.mockResolvedValueOnce(null);

        await expect(expressGraphSync()).resolves.toEqual({
            resetFailed: false,
            resetCompleted: true
        });
    });

    it('treats ENOENT and NSFileNoSuchFileError cleanup rejections as successful no-ops', async () => {
        (settingsStore as any).isSqlite = false;
        const enoent = Object.assign(new Error('ENOENT: no such file'), {
            code: 'ENOENT'
        });
        const cocoaMissing = Object.assign(new Error('No such file'), {
            domain: 'NSCocoaErrorDomain',
            nativeErrorCode: 4
        });
        DEBUG_deleteSpeedloaderLastrunFile.mockRejectedValueOnce(enoent);
        DEBUG_deleteSpeedloaderDgraphDirectory.mockRejectedValueOnce(
            cocoaMissing
        );

        await expect(expressGraphSync()).resolves.toEqual({
            resetFailed: false,
            resetCompleted: true
        });
    });

    it('reports resetCompleted false on a normal startup without graph reset', async () => {
        (settingsStore.settings as any).resetExpressGraphSyncOnStartup = false;

        await expect(expressGraphSync()).resolves.toEqual({
            resetFailed: false,
            resetCompleted: false
        });
        expect(resetGraphDb).not.toHaveBeenCalled();
    });
});
