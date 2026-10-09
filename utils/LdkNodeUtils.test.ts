const mockMkdir = jest.fn();
const mockExists = jest.fn();
const mockUnlink = jest.fn();
const mockStart = jest.fn();
const mockStop = jest.fn();
const mockSyncWallets = jest.fn();
const mockStatus = jest.fn();
const mockInitializeNode = jest.fn();
const mockMnemonicToSeed = jest.fn();

jest.mock('react-native', () => ({
    Platform: { OS: 'ios' }
}));

jest.mock('react-native-fs', () => ({
    DocumentDirectoryPath: '/mock/documents',
    mkdir: (...args: any[]) => mockMkdir(...args),
    exists: (...args: any[]) => mockExists(...args),
    unlink: (...args: any[]) => mockUnlink(...args),
    writeFile: jest.fn()
}));

jest.mock('../ldknode/LdkNodeInjection', () => ({
    __esModule: true,
    default: {
        node: {
            start: (...args: any[]) => mockStart(...args),
            stop: (...args: any[]) => mockStop(...args),
            syncWallets: (...args: any[]) => mockSyncWallets(...args),
            status: (...args: any[]) => mockStatus(...args)
        },
        utils: {
            initializeNode: (...args: any[]) => mockInitializeNode(...args)
        },
        crypto: {
            mnemonicToSeed: (...args: any[]) => mockMnemonicToSeed(...args)
        }
    }
}));

jest.mock('./LocaleUtils', () => ({
    localeString: (key: string) => key
}));

jest.mock('./VssAuthUtils', () => ({
    deriveVssSigningKeyFromSeed: jest.fn(() => ({
        privateKey: new Uint8Array([1]),
        publicKey: new Uint8Array([2])
    }))
}));

import { Platform } from 'react-native';
import {
    createLdkNodeDirectory,
    createLdkNodeWallet,
    deleteLdkNodeWallet,
    ensureLdkNodeBackupExclusion,
    getLdkNodeBaseDirectory,
    getLdkNodeStoragePath,
    ldkNodeLifecycle,
    startLdkNodeWallet,
    stopLdkNode
} from './LdkNodeUtils';

describe('LdkNodeUtils', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        ldkNodeLifecycle.resetForTests();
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
            // 'boom' doesn't match shouldRetry (LDK_NODE_NOT_INITIALIZED),
            // so start fails fast and rethrows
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

        it('rethrows a fee rate start error without syncing', async () => {
            const warnSpy = jest
                .spyOn(console, 'warn')
                .mockImplementation(() => {});
            mockMkdir.mockResolvedValue(undefined);
            mockStart.mockRejectedValue(
                new Error('FeerateEstimationUpdateFailed')
            );

            await expect(
                startLdkNodeWallet({
                    nodeDir: 'abc-123',
                    seedMnemonic: 'x',
                    network: 'mainnet',
                    skipInit: true
                })
            ).rejects.toThrow('FeerateEstimationUpdateFailed');

            expect(mockSyncWallets).not.toHaveBeenCalled();
            warnSpy.mockRestore();
        });

        describe('offline start', () => {
            const start = (offline: boolean) =>
                startLdkNodeWallet({
                    nodeDir: 'abc-123',
                    seedMnemonic: 'x',
                    network: 'mainnet',
                    vssServerUrl: 'https://vss.example.com',
                    offline
                });

            beforeEach(() => {
                jest.spyOn(console, 'log').mockImplementation(() => {});
                mockMkdir.mockResolvedValue(undefined);
                mockInitializeNode.mockResolvedValue({});
                mockMnemonicToSeed.mockResolvedValue('00');
                mockStart.mockResolvedValue(undefined);
                mockSyncWallets.mockResolvedValue(undefined);
                mockStatus.mockResolvedValue({
                    latestRgsSnapshotTimestamp: 1
                });
            });

            afterEach(() => jest.restoreAllMocks());

            it('builds an existing node without VSS when offline', async () => {
                // A local DB and no restore marker
                mockExists.mockImplementation(async (path: string) =>
                    path.endsWith('/ldk_node_data.sqlite')
                );

                await start(true);

                const [args] = mockInitializeNode.mock.calls[0];
                expect(args.vssConfig).toBeUndefined();
                expect(args.vssKey).toBeUndefined();
                expect(args.failOnVssError).toBe(false);
                expect(mockMnemonicToSeed).not.toHaveBeenCalled();
            });

            it('keeps VSS and the hard failure when offline without a local DB', async () => {
                mockExists.mockResolvedValue(false);

                await start(true);

                const [args] = mockInitializeNode.mock.calls[0];
                expect(args.vssConfig).toEqual({
                    url: 'https://vss.example.com',
                    storeId: '02'
                });
                expect(args.failOnVssError).toBe(true);
            });

            it('skips the wallet sync and RGS check when offline', async () => {
                // A local DB and no restore marker
                mockExists.mockImplementation(async (path: string) =>
                    path.endsWith('/ldk_node_data.sqlite')
                );
                mockStatus.mockResolvedValue({});
                const onSyncStart = jest.fn();

                const result = await startLdkNodeWallet({
                    nodeDir: 'abc-123',
                    seedMnemonic: 'x',
                    network: 'mainnet',
                    offline: true,
                    onSyncStart
                });

                expect(mockStart).toHaveBeenCalledTimes(1);
                expect(mockSyncWallets).not.toHaveBeenCalled();
                expect(onSyncStart).not.toHaveBeenCalled();
                expect(result).toEqual({ vssError: undefined });
            });

            it('syncs and reports an empty RGS graph when online', async () => {
                // A local DB and no restore marker
                mockExists.mockImplementation(async (path: string) =>
                    path.endsWith('/ldk_node_data.sqlite')
                );
                mockStatus.mockResolvedValue({});

                const result = await start(false);

                expect(mockSyncWallets).toHaveBeenCalledTimes(1);
                expect(result.rgsError).toBe(
                    'components.AlertModal.rgsEmptyGraph'
                );
            });

            it('builds an existing node with VSS when online', async () => {
                // A local DB and no restore marker
                mockExists.mockImplementation(async (path: string) =>
                    path.endsWith('/ldk_node_data.sqlite')
                );

                await start(false);

                const [args] = mockInitializeNode.mock.calls[0];
                expect(args.vssConfig).toEqual({
                    url: 'https://vss.example.com',
                    storeId: '02'
                });
                expect(args.failOnVssError).toBe(false);
            });
        });
    });

    describe('lifecycle serialization', () => {
        it('serializes concurrent startLdkNodeWallet + stopLdkNode and skips sync on the superseded start', async () => {
            const logSpy = jest
                .spyOn(console, 'log')
                .mockImplementation(() => {});
            const events: string[] = [];
            let resolveStart!: () => void;
            let signalStartEntered!: () => void;
            const startEntered = new Promise<void>((resolve) => {
                signalStartEntered = resolve;
            });

            mockMkdir.mockResolvedValue(undefined);
            mockStart.mockImplementation(
                () =>
                    new Promise<void>((resolve) => {
                        events.push('native-start-begin');
                        signalStartEntered();
                        resolveStart = () => {
                            events.push('native-start-end');
                            resolve();
                        };
                    })
            );
            mockStop.mockImplementation(async () => {
                events.push('native-stop');
            });

            const onSyncStart = jest.fn();
            const startPromise = startLdkNodeWallet({
                nodeDir: 'wallet-a',
                seedMnemonic: 'test seed',
                network: 'mainnet',
                skipInit: true,
                onSyncStart
            });

            // Wait until native start is deterministically in flight
            await startEntered;

            const stopPromise = stopLdkNode();

            // stop must wait behind the in-flight native start
            expect(events).toEqual(['native-start-begin']);

            resolveStart();
            const [startResult] = await Promise.all([
                startPromise,
                stopPromise
            ]);

            expect(startResult).toEqual({ superseded: true });
            expect(events).toEqual([
                'native-start-begin',
                'native-start-end',
                'native-stop'
            ]);
            expect(onSyncStart).not.toHaveBeenCalled();
            expect(mockSyncWallets).not.toHaveBeenCalled();
            expect(mockStatus).not.toHaveBeenCalled();
            expect(ldkNodeLifecycle.state).toBe('STOPPED');
            logSpy.mockRestore();
        });

        it('does not block stopLdkNode behind an in-flight syncWallets call and skips stale status check', async () => {
            const logSpy = jest
                .spyOn(console, 'log')
                .mockImplementation(() => {});
            const events: string[] = [];
            let resolveSync!: () => void;
            let signalSyncEntered!: () => void;
            const syncEntered = new Promise<void>((resolve) => {
                signalSyncEntered = resolve;
            });

            mockMkdir.mockResolvedValue(undefined);
            mockStart.mockResolvedValue(undefined);
            mockSyncWallets.mockImplementation(
                () =>
                    new Promise<void>((resolve) => {
                        events.push('sync-begin');
                        signalSyncEntered();
                        resolveSync = () => {
                            events.push('sync-end');
                            resolve();
                        };
                    })
            );
            mockStop.mockImplementation(async () => {
                events.push('native-stop');
            });

            const startPromise = startLdkNodeWallet({
                nodeDir: 'wallet-a',
                seedMnemonic: 'test seed',
                network: 'mainnet',
                skipInit: true
            });

            // Wait until start finishes and enters syncWallets()
            await syncEntered;
            expect(events).toEqual(['sync-begin']);

            // stopLdkNode resolves immediately without waiting on syncWallets
            await stopLdkNode();
            expect(events).toEqual(['sync-begin', 'native-stop']);
            expect(ldkNodeLifecycle.state).toBe('STOPPED');

            // When the stale sync finally resolves, status() is skipped
            resolveSync();
            expect(await startPromise).toEqual({ superseded: true });
            expect(mockStatus).not.toHaveBeenCalled();
            logSpy.mockRestore();
        });

        it('returns superseded without stale sync errors when syncWallets rejects after stopLdkNode', async () => {
            const logSpy = jest
                .spyOn(console, 'log')
                .mockImplementation(() => {});
            const warnSpy = jest
                .spyOn(console, 'warn')
                .mockImplementation(() => {});
            let rejectSync!: (err: Error) => void;
            let signalSyncEntered!: () => void;
            const syncEntered = new Promise<void>((resolve) => {
                signalSyncEntered = resolve;
            });

            mockMkdir.mockResolvedValue(undefined);
            mockStart.mockResolvedValue(undefined);
            mockSyncWallets.mockImplementation(
                () =>
                    new Promise<void>((_resolve, reject) => {
                        signalSyncEntered();
                        rejectSync = reject;
                    })
            );
            mockStop.mockResolvedValue(undefined);

            const startPromise = startLdkNodeWallet({
                nodeDir: 'wallet-a',
                seedMnemonic: 'test seed',
                network: 'mainnet',
                skipInit: true
            });

            await syncEntered;
            await stopLdkNode();

            rejectSync(new Error('Esplora sync failed after stop'));
            const result = await startPromise;

            expect(result).toEqual({ superseded: true });
            expect(result.esploraError).toBeUndefined();
            expect(result.vssError).toBeUndefined();
            expect(result.rgsError).toBeUndefined();
            expect(mockStatus).not.toHaveBeenCalled();
            logSpy.mockRestore();
            warnSpy.mockRestore();
        });

        it('cleans up partial wallet dir on createLdkNodeWallet failure without deadlocking the queue', async () => {
            mockMkdir.mockResolvedValue(undefined);
            mockExists.mockResolvedValue(true);
            mockUnlink.mockResolvedValue(undefined);
            mockMnemonicToSeed.mockResolvedValue('00'.repeat(64));
            mockInitializeNode.mockRejectedValue(new Error('init failed'));

            await expect(
                createLdkNodeWallet({
                    nodeDir: 'wallet-fail',
                    seedMnemonic: 'abandon abandon abandon',
                    network: 'mainnet'
                })
            ).rejects.toThrow('init failed');

            expect(mockUnlink).toHaveBeenCalledWith(
                '/mock/documents/ldk-node/wallet-fail'
            );
            expect(ldkNodeLifecycle.state).toBe('STOPPED');

            // Subsequent delete still runs cleanly (queue is not deadlocked)
            mockExists.mockResolvedValue(false);
            await expect(
                deleteLdkNodeWallet('wallet-fail')
            ).resolves.toBeUndefined();
        });

        it('preserves RUNNING state when LdkNode.node.stop rejects while keeping stopLdkNode non-throwing', async () => {
            const logSpy = jest
                .spyOn(console, 'log')
                .mockImplementation(() => {});
            mockMkdir.mockResolvedValue(undefined);
            mockStart.mockResolvedValue(undefined);
            mockSyncWallets.mockResolvedValue(undefined);
            mockStatus.mockResolvedValue({ latestRgsSnapshotTimestamp: 123 });

            await startLdkNodeWallet({
                nodeDir: 'wallet-a',
                seedMnemonic: 'test seed',
                network: 'mainnet',
                skipInit: true
            });
            expect(ldkNodeLifecycle.state).toBe('RUNNING');

            mockStop.mockRejectedValueOnce(new Error('stop busy'));
            await expect(stopLdkNode()).resolves.toBeUndefined();
            expect(ldkNodeLifecycle.state).toBe('RUNNING');
            expect(ldkNodeLifecycle.activeNode).toEqual({
                type: 'ldk-node',
                dir: 'wallet-a'
            });
            logSpy.mockRestore();
        });
    });

    describe('superseded builds', () => {
        const deferred = <T = any>() => {
            let resolve!: (value: T) => void;
            let reject!: (reason?: any) => void;
            const promise = new Promise<T>((res, rej) => {
                resolve = res;
                reject = rej;
            });
            return { promise, resolve, reject };
        };
        const flush = async () => {
            for (let i = 0; i < 50; i++) await Promise.resolve();
        };
        // Follows the buildControl contract of the real initializeNode,
        // pinned in ldknode/LdkNodeInjection.buildControl.test.ts
        const initializeWith =
            (build: Promise<any>, events: string[], name: string) =>
            async ({ buildControl }: any) => {
                buildControl.throwIfCancelled();
                events.push(`build-${name}`);
                buildControl.onBuildStarted(build);
                return Promise.race([build, buildControl.cancelled]);
            };
        const startWallet = (nodeDir: string) =>
            startLdkNodeWallet({
                nodeDir,
                seedMnemonic: 'test seed',
                network: 'mainnet'
            });
        const codeOf = (promise: Promise<unknown>) =>
            promise.then(
                () => 'resolved',
                (e) => e?.code ?? e?.message
            );

        let events: string[];

        beforeEach(() => {
            events = [];
            jest.spyOn(console, 'log').mockImplementation(() => {});
            jest.spyOn(console, 'warn').mockImplementation(() => {});
            mockMkdir.mockResolvedValue(undefined);
            mockUnlink.mockImplementation(async (path: string) => {
                events.push(`unlink ${path}`);
            });
            // local DB present, no restore marker, wallet dirs exist
            mockExists.mockImplementation(
                async (path: string) => !path.endsWith('.restoring')
            );
            mockMnemonicToSeed.mockResolvedValue('00'.repeat(64));
            mockStart.mockImplementation(async () => {
                events.push('native-start');
            });
            mockStop.mockImplementation(async () => {
                events.push('native-stop');
            });
            mockSyncWallets.mockResolvedValue(undefined);
            mockStatus.mockResolvedValue({ latestRgsSnapshotTimestamp: 1 });
        });

        it('stopLdkNode does not wait for a start whose build is waiting on VSS', async () => {
            const build = deferred();
            mockInitializeNode.mockImplementation(
                initializeWith(build.promise, events, 'a')
            );

            const start = codeOf(startWallet('wallet-a'));
            await flush();
            await stopLdkNode();

            expect(events).toEqual(['build-a', 'native-stop', 'native-stop']);
            expect(await start).toBe('build_cancelled');
            expect(ldkNodeLifecycle.state).toBe('STOPPED');
            build.resolve({});
        });

        it('skips the build of a start superseded before it ran', async () => {
            const stopping = deferred<void>();
            mockStop.mockImplementationOnce(() => stopping.promise);
            mockInitializeNode.mockImplementation(
                initializeWith(Promise.resolve({}), events, 'a')
            );

            const firstStop = stopLdkNode();
            const start = codeOf(startWallet('wallet-a'));
            const secondStop = stopLdkNode();
            stopping.resolve();
            await Promise.all([firstStop, secondStop]);

            expect(await start).toBe('build_cancelled');
            expect(mockInitializeNode).not.toHaveBeenCalled();
            expect(mockStart).not.toHaveBeenCalled();
        });

        it('does not start a node whose build finished after a stop was requested', async () => {
            const build = deferred();
            mockInitializeNode.mockImplementation(
                initializeWith(build.promise, events, 'a')
            );

            const start = codeOf(startWallet('wallet-a'));
            await flush();
            build.resolve({});
            const stop = stopLdkNode();

            expect(await start).toBe('build_cancelled');
            await stop;
            expect(mockStart).not.toHaveBeenCalled();
            expect(ldkNodeLifecycle.state).toBe('STOPPED');
        });

        it('stops the native node before the next wallet is configured', async () => {
            const buildA = deferred();
            mockInitializeNode
                .mockImplementationOnce(
                    initializeWith(buildA.promise, events, 'a')
                )
                .mockImplementationOnce(
                    initializeWith(Promise.resolve({}), events, 'b')
                );

            const startA = codeOf(startWallet('wallet-a'));
            await flush();
            await startWallet('wallet-b');

            expect(await startA).toBe('build_cancelled');
            expect(events).toEqual([
                'build-a',
                'native-stop',
                'build-b',
                'native-start'
            ]);
            buildA.resolve({});
        });

        it('stops the native node when a build resolves immediately before the next wallet starts', async () => {
            const buildA = deferred();
            mockInitializeNode
                .mockImplementationOnce(
                    initializeWith(buildA.promise, events, 'a')
                )
                .mockImplementationOnce(
                    initializeWith(Promise.resolve({}), events, 'b')
                );

            const startA = codeOf(startWallet('wallet-a'));
            await flush();
            buildA.resolve({});
            await startWallet('wallet-b');

            expect(await startA).toBe('build_cancelled');
            expect(events).toEqual([
                'build-a',
                'native-stop',
                'build-b',
                'native-start'
            ]);
        });

        it('deleteLdkNodeWallet waits for a build a superseded start left running', async () => {
            const build = deferred();
            mockInitializeNode.mockImplementation(
                initializeWith(build.promise, events, 'a')
            );

            const start = codeOf(startWallet('wallet-a'));
            await flush();
            await stopLdkNode();
            const deletion = deleteLdkNodeWallet('wallet-a');
            await flush();
            expect(mockUnlink).not.toHaveBeenCalled();

            build.resolve({});
            await deletion;
            expect(events).toContain(
                'unlink /mock/documents/ldk-node/wallet-a'
            );
            expect(await start).toBe('build_cancelled');
        });

        it('a new start of the same wallet waits for the build the superseded one left running', async () => {
            const firstBuild = deferred();
            mockInitializeNode
                .mockImplementationOnce(
                    initializeWith(firstBuild.promise, events, 'first')
                )
                .mockImplementationOnce(
                    initializeWith(Promise.resolve({}), events, 'second')
                );

            const first = codeOf(startWallet('wallet-a'));
            await flush();
            await stopLdkNode();
            const second = startWallet('wallet-a');
            await flush();
            expect(mockInitializeNode).toHaveBeenCalledTimes(1);

            firstBuild.resolve({});
            await second;
            expect(mockInitializeNode).toHaveBeenCalledTimes(2);
            expect(await first).toBe('build_cancelled');
            expect(ldkNodeLifecycle.state).toBe('RUNNING');
        });

        it('removes the directory of a cancelled wallet creation once its build is done', async () => {
            const build = deferred();
            mockInitializeNode.mockImplementation(
                initializeWith(build.promise, events, 'new')
            );

            const create = codeOf(
                createLdkNodeWallet({
                    nodeDir: 'wallet-new',
                    seedMnemonic: 'test seed',
                    network: 'mainnet'
                })
            );
            await flush();
            await stopLdkNode();
            expect(await create).toBe('build_cancelled');
            await flush();
            expect(mockUnlink).not.toHaveBeenCalled();

            build.resolve({});
            await flush();
            expect(mockUnlink).toHaveBeenCalledWith(
                '/mock/documents/ldk-node/wallet-new'
            );
        });

        it('cancels wallet creation when its build resolves immediately before stopLdkNode', async () => {
            const build = deferred();
            mockInitializeNode.mockImplementation(
                initializeWith(build.promise, events, 'new')
            );

            const create = codeOf(
                createLdkNodeWallet({
                    nodeDir: 'wallet-new',
                    seedMnemonic: 'test seed',
                    network: 'mainnet'
                })
            );
            await flush();
            build.resolve({});
            await stopLdkNode();

            expect(await create).toBe('build_cancelled');
            expect(events.slice(0, 2)).toEqual(['build-new', 'native-stop']);
            await flush();
            expect(mockUnlink).toHaveBeenCalledWith(
                '/mock/documents/ldk-node/wallet-new'
            );
            expect(ldkNodeLifecycle.state).toBe('STOPPED');
        });

        it('skips directory cleanup when a cancelled wallet creation build later rejects with vss_error', async () => {
            const build = deferred();
            mockInitializeNode.mockImplementation(
                initializeWith(build.promise, events, 'new')
            );

            const create = codeOf(
                createLdkNodeWallet({
                    nodeDir: 'wallet-new',
                    seedMnemonic: 'test seed',
                    network: 'mainnet',
                    failOnVssError: true
                })
            );
            await flush();
            await stopLdkNode();
            expect(await create).toBe('build_cancelled');
            await flush();
            expect(mockUnlink).not.toHaveBeenCalled();

            build.reject(
                Object.assign(new Error('VSS server timed out'), {
                    code: 'vss_error'
                })
            );
            await flush();
            expect(mockUnlink).not.toHaveBeenCalled();
        });

        it('skips directory cleanup when a cancelled creation build rejects with vss_error during native stop', async () => {
            const build = deferred();
            const nativeStop = deferred<void>();
            mockStop.mockImplementationOnce(() => nativeStop.promise);
            mockInitializeNode.mockImplementation(
                initializeWith(build.promise, events, 'new')
            );

            const create = codeOf(
                createLdkNodeWallet({
                    nodeDir: 'wallet-new',
                    seedMnemonic: 'test seed',
                    network: 'mainnet',
                    failOnVssError: true
                })
            );
            await flush();
            const stop = stopLdkNode();
            await flush();

            // Build rejects with vss_error while initNode is still awaiting
            // LdkNode.node.stop(), removing the entry from nodeBuilds before
            // createLdkNodeWallet's catch block runs
            build.reject(
                Object.assign(new Error('VSS server timed out'), {
                    code: 'vss_error'
                })
            );
            await flush();

            nativeStop.resolve();
            await stop;
            expect(await create).toBe('build_cancelled');
            await flush();
            expect(mockUnlink).not.toHaveBeenCalled();
        });

        it('deleteLdkNodeWallet waits for a cancelled creation cleanup instead of unlinking concurrently', async () => {
            const build = deferred();
            const unlinkGate = deferred<void>();
            const dirPath = '/mock/documents/ldk-node/wallet-new';
            let dirExists = true;
            let activeUnlinks = 0;
            let maxConcurrentUnlinks = 0;

            mockExists.mockImplementation(async (path: string) => {
                if (path === dirPath) return dirExists;
                return false;
            });
            mockUnlink.mockImplementation(async (path: string) => {
                if (path !== dirPath) return;
                activeUnlinks++;
                maxConcurrentUnlinks = Math.max(
                    maxConcurrentUnlinks,
                    activeUnlinks
                );
                events.push(`unlink-begin ${path}`);
                await unlinkGate.promise;
                dirExists = false;
                activeUnlinks--;
                events.push(`unlink-end ${path}`);
            });
            mockInitializeNode.mockImplementation(
                initializeWith(build.promise, events, 'new')
            );

            const create = codeOf(
                createLdkNodeWallet({
                    nodeDir: 'wallet-new',
                    seedMnemonic: 'test seed',
                    network: 'mainnet'
                })
            );
            await flush();
            await stopLdkNode();
            expect(await create).toBe('build_cancelled');

            // Simulates Clear Data's orphan sweep targeting the unsaved dir
            const deletion = deleteLdkNodeWallet('wallet-new');
            await flush();
            expect(mockUnlink).not.toHaveBeenCalled();

            build.resolve({});
            await flush();
            expect(mockUnlink).toHaveBeenCalledTimes(1);

            unlinkGate.resolve();
            await deletion;
            expect(maxConcurrentUnlinks).toBe(1);
            expect(mockUnlink).toHaveBeenCalledTimes(1);
        });

        it('deleteLdkNodeWallet waits when a cancelled creation cleanup is already mid-unlink', async () => {
            const build = deferred();
            const unlinkGate = deferred<void>();
            const dirPath = '/mock/documents/ldk-node/wallet-new';
            let dirExists = true;
            let activeUnlinks = 0;
            let maxConcurrentUnlinks = 0;

            mockExists.mockImplementation(async (path: string) => {
                if (path === dirPath) return dirExists;
                return false;
            });
            mockUnlink.mockImplementation(async (path: string) => {
                if (path !== dirPath) return;
                activeUnlinks++;
                maxConcurrentUnlinks = Math.max(
                    maxConcurrentUnlinks,
                    activeUnlinks
                );
                await unlinkGate.promise;
                dirExists = false;
                activeUnlinks--;
            });
            mockInitializeNode.mockImplementation(
                initializeWith(build.promise, events, 'new')
            );

            const create = codeOf(
                createLdkNodeWallet({
                    nodeDir: 'wallet-new',
                    seedMnemonic: 'test seed',
                    network: 'mainnet'
                })
            );
            await flush();
            await stopLdkNode();
            expect(await create).toBe('build_cancelled');

            // Build finishes first, so nodeBuilds is empty and deferred
            // cleanup is now mid-unlink when Clear Data calls deleteLdkNodeWallet
            build.resolve({});
            await flush();
            expect(mockUnlink).toHaveBeenCalledTimes(1);

            const deletion = deleteLdkNodeWallet('wallet-new');
            await flush();
            expect(mockUnlink).toHaveBeenCalledTimes(1);

            unlinkGate.resolve();
            await deletion;
            expect(maxConcurrentUnlinks).toBe(1);
            expect(mockUnlink).toHaveBeenCalledTimes(1);
        });

        it('skips a wallet creation superseded before it ran', async () => {
            const stopping = deferred<void>();
            mockStop.mockImplementationOnce(() => stopping.promise);

            const firstStop = stopLdkNode();
            const create = codeOf(
                createLdkNodeWallet({
                    nodeDir: 'wallet-new',
                    seedMnemonic: 'test seed',
                    network: 'mainnet'
                })
            );
            const secondStop = stopLdkNode();
            stopping.resolve();
            await Promise.all([firstStop, secondStop]);

            expect(await create).toBe('build_cancelled');
            expect(mockMkdir).not.toHaveBeenCalled();
            expect(mockInitializeNode).not.toHaveBeenCalled();
        });

        it('a start waiting for an earlier build of its wallet gives way to a stop', async () => {
            const firstBuild = deferred();
            mockInitializeNode.mockImplementation(
                initializeWith(firstBuild.promise, events, 'first')
            );

            const first = codeOf(startWallet('wallet-a'));
            await flush();
            await stopLdkNode();
            const second = codeOf(startWallet('wallet-a'));
            await flush();
            await stopLdkNode();

            expect(await second).toBe('build_cancelled');
            expect(await first).toBe('build_cancelled');
            expect(mockInitializeNode).toHaveBeenCalledTimes(1);
            firstBuild.resolve({});
        });

        it('does not wait on a build that already finished', async () => {
            mockInitializeNode.mockImplementation(
                initializeWith(Promise.resolve({}), events, 'a')
            );

            await startWallet('wallet-a');
            await flush();
            await stopLdkNode();
            await startWallet('wallet-a');

            expect(console.log).not.toHaveBeenCalledWith(
                'LDK Node: waiting for an earlier build of this wallet'
            );
        });
    });
});
