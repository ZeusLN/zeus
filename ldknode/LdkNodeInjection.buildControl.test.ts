const mockNativeCalls: string[] = [];
const mockNative: Record<string, jest.Mock> = {};

jest.mock('react-native', () => ({
    NativeModules: {
        // Every native method resolves at once unless a test overrides it
        LdkNodeModule: new Proxy(
            {},
            {
                get: (_target, name: string) => {
                    if (!mockNative[name]) {
                        mockNative[name] = jest.fn(async () => {
                            mockNativeCalls.push(name);
                            return undefined;
                        });
                    }
                    return mockNative[name];
                }
            }
        )
    },
    Platform: { OS: 'ios' }
}));
jest.mock('react-native-fs', () => ({
    exists: jest.fn(async () => true)
}));
jest.mock('../utils/VssAuthUtils', () => ({
    generateVssAuthHeaders: jest.fn(() => ({}))
}));

import LdkNodeInjection from './LdkNodeInjection';
import type { NodeBuildControl } from './LdkNodeInjection';

const initialize = (buildControl?: NodeBuildControl) =>
    LdkNodeInjection.utils.initializeNode({
        network: 'regtest' as any,
        storagePath: '/mock/ldk-node/wallet-a',
        esploraServerUrl: 'http://esplora',
        mnemonic: 'test seed',
        vssConfig: { url: 'http://vss', storeId: 'store' },
        buildControl
    });

const control = (
    overrides: Partial<NodeBuildControl> = {}
): NodeBuildControl => ({
    throwIfCancelled: () => {},
    cancelled: new Promise<never>(() => {}),
    onBuildStarted: () => {},
    ...overrides
});

describe('LdkNodeInjection initializeNode build control', () => {
    beforeEach(() => {
        mockNativeCalls.length = 0;
        Object.values(mockNative).forEach((mock) => mock.mockClear());
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    it('runs every setter and checks for cancellation before dispatching the build', async () => {
        const cancelled = Object.assign(new Error('cancelled'), {
            code: 'build_cancelled'
        });
        const throwIfCancelled = jest.fn(() => {
            // the setters have all run by the time the check happens
            expect(mockNativeCalls).toContain('setVssBuildTimeout');
            expect(mockNativeCalls).toContain('setVssFailOnError');
            throw cancelled;
        });

        await expect(initialize(control({ throwIfCancelled }))).rejects.toBe(
            cancelled
        );

        expect(throwIfCancelled).toHaveBeenCalledTimes(1);
        expect(mockNativeCalls).toContain('createBuilder');
        expect(mockNativeCalls).not.toContain('buildNode');
    });

    it('stops waiting for a build once cancelled and hands the build to the caller', async () => {
        const build = new Promise(() => {});
        mockNative.buildNode = jest.fn(() => build);
        const onBuildStarted = jest.fn();
        let cancel!: (e: Error) => void;
        const cancelled = new Promise<never>((_resolve, reject) => {
            cancel = reject;
        });
        const error = new Error('superseded');

        const init = initialize(control({ cancelled, onBuildStarted }));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(mockNative.buildNode).toHaveBeenCalledTimes(1);
        expect(onBuildStarted).toHaveBeenCalledWith(build);

        cancel(error);
        await expect(init).rejects.toBe(error);
    });

    it('returns the build result when not cancelled', async () => {
        mockNative.buildNode = jest.fn(async () => ({ vssError: 'slow' }));

        await expect(initialize(control())).resolves.toEqual({
            vssError: 'slow'
        });
        mockNative.buildNode = jest.fn(async () => null);
        await expect(initialize()).resolves.toEqual({ vssError: undefined });
    });
});
