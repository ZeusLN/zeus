// A refresh that outlives a wallet switch must stop without touching the
// newly selected wallet's state, on every backend (#2713, #4948). Runs the
// production Wallet/Settings methods and the real WalletRefreshRunner; node
// calls and stores are controlled.
jest.mock('../../utils/LocaleUtils');
jest.mock('../../utils/LockKdf');

import WalletRefreshRunner from '../../utils/WalletRefreshRunner';
import {
    LndErrorCode,
    createLndError,
    getErrorMessage,
    isLndError,
    isTransientRpcError,
    matchesLndErrorCode,
    retryOnTransientError
} from '../../utils/LndMobileErrors';
import { sourceMethods } from '../../backends/lncTestUtils';
import {
    deriveVerifier,
    hasLockCredential
} from '../../utils/LockVerifierUtils';
import * as WalletRecoveryUtils from '../../utils/WalletRecoveryUtils';

const deferred = <T = void>() => {
    let resolve!: (value: T) => void;
    let reject!: (error: any) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

const getLspConfigForNetwork = jest.fn((): any => ({}));
const getTrustedZeroConfPeers = jest.fn((): string[] => []);

const nodes = [
    { implementation: 'ldk-node', ldkMnemonic: 'm', ldkNodeDir: 'a' },
    { implementation: 'lnd', host: 'b' },
    { implementation: 'embedded-lnd', lndDir: 'c' },
    { implementation: 'cln-rest', host: 'd' },
    { implementation: 'ldk-node', ldkMnemonic: 'm2', ldkNodeDir: 'e' }
];

// With realLogin, the login and session methods are the production ones
// instead of stubs, so a test can read sessionStarted() after startup.
// processSharedQRImageFast replaces the share read, which finds no share by
// default.
function setup(
    selectedNode: number,
    {
        realLogin = false,
        processSharedQRImageFast = async (): Promise<any> => null
    } = {}
) {
    const BackendUtils = {
        supportsAccounts: () => false,
        supportsLightningAddress: () => false,
        supportsCashuWallet: () => false,
        supportsFlowLSP: () => false,
        supportsNostrWalletConnectService: () => false,
        supportsSplicing: jest.fn(() => false),
        clearCachedCalls: () => {}
    };
    const ldk = {
        stopLdkNode: jest.fn(async () => {}),
        startLdkNodeWallet: jest.fn(),
        waitForLdkNodeReady: jest.fn(async () => {})
    };
    const lnd = {
        stopLnd: jest.fn(async () => {}),
        initializeLnd: jest.fn(async () => {}),
        startLnd: jest.fn(),
        waitForRpcReady: jest.fn(async () => {}),
        resetMissionControl: jest.fn(async () => {})
    };
    const Settings = sourceMethods(
        'stores/SettingsStore.ts',
        'SettingsStore',
        [
            'getConnectionGuard',
            'setConnectingStatus',
            'acquireFetchLock',
            'releaseFetchLock',
            'setInitialStart',
            ...(realLogin
                ? [
                      'loginRequired',
                      'loginMethodConfigured',
                      'isBiometryConfigured',
                      'setLoginStatus',
                      'setPosStatus',
                      'sessionStarted'
                  ]
                : [])
        ],
        // loginMethodConfigured checks the stored credentials with
        // hasLockCredential
        { BackendUtils, hasLockCredential }
    );
    const settings = new Settings();
    Object.assign(settings, {
        settings: {
            nodes,
            selectedNode,
            lightningAddress: { enabled: false },
            ecash: { enableCashu: false }
        },
        implementation: nodes[selectedNode].implementation,
        connecting: true,
        fetchLock: false,
        fetchLockSeq: 0,
        connectionSeq: 0,
        triggerSettingsRefresh: false,
        // read from the store, not the node entry
        ldkMnemonic: 'm',
        ldkNodeDir: 'a',
        error: false,
        errorMsg: '',
        loggedIn: false,
        posStatus: 'unselected'
    });
    settings.getSettings = jest.fn(async () => settings.settings);
    settings.setChannelMigrating = jest.fn();
    if (!realLogin) {
        settings.loginRequired = () => false;
        settings.setLoginStatus = jest.fn();
    }
    settings.updateSettings = jest.fn(async () => {});
    jest.spyOn(settings, 'setConnectingStatus');

    const repairMissingChannelEdges = jest.fn(async () => {});
    const Storage = {
        getItem: jest.fn(async (): Promise<any> => false),
        setItem: async () => {}
    };
    const LinkingUtils = {
        handleInitialUrl: jest.fn(),
        processPendingDeepLink: jest.fn()
    };
    const isWipePending = jest.fn(async () => false);
    const restartNeeded = jest.fn();
    const expressGraphSync = jest.fn(async () => ({
        resetFailed: false,
        resetCompleted: false
    }));
    const Wallet = sourceMethods(
        'views/Wallet/Wallet.tsx',
        'Wallet',
        [
            'getSettingsAndNavigate',
            'fetchData',
            'fetchDataCore',
            'retryConnection',
            'handleFocus',
            'showConnectError'
        ],
        {
            BackendUtils,
            ...ldk,
            ...lnd,
            getLspConfigForNetwork,
            getTrustedZeroConfPeers,
            DEFAULT_SCORER_URL: 'scorer',
            DEFAULT_VSS_SERVER: 'vss',
            localeString: (s: string) => s,
            isBatterySaverEnabled: async () => false,
            expressGraphSync,
            LndErrorCode,
            getErrorMessage,
            isLndError,
            isTransientRpcError,
            matchesLndErrorCode,
            retryOnTransientError,
            restartNeeded,
            LinkingUtils,
            Storage,
            NO_BACKUP_FOUND: 'No backup found',
            CHANNEL_MIGRATION_ACTIVE: 'test-migration-flag',
            IS_BACKED_UP_KEY: 'backup-complete-v2',
            processSharedQRImageFast,
            Platform: { OS: 'ios' },
            applySystemNavigationBarTheme: jest.fn(),
            themeColor: () => '#000',
            isLightTheme: () => false,
            autoPurgeLegacyKeychain: jest.fn(),
            PosEnabled: { Disabled: 'disabled', Standalone: 'standalone' },
            repairMissingChannelEdges,
            isWipePending,
            BackHandler: { addEventListener: () => ({ remove: () => {} }) },
            ...WalletRecoveryUtils
        }
    );
    const view = new Wallet();
    view.props = {
        SettingsStore: settings,
        navigation: { navigate: jest.fn(), isFocused: () => true }
    };
    for (const name of [
        'AlertStore',
        'NodeInfoStore',
        'BalanceStore',
        'CashuStore',
        'ChannelsStore',
        'TransactionsStore',
        'UTXOsStore',
        'ContactStore',
        'PosStore',
        'FiatStore',
        'LSPStore',
        'ChannelBackupStore',
        'SyncStore',
        'LightningAddressStore',
        'LnurlPayStore',
        'NotesStore',
        'SpliceStore',
        'SwapStore',
        'NostrWalletConnectStore',
        'UnitsStore'
    ])
        view.props[name] = { reset: jest.fn() };
    const { AlertStore, NodeInfoStore, BalanceStore, ChannelsStore } =
        view.props;
    AlertStore.setVssError = jest.fn();
    AlertStore.setEsploraError = jest.fn();
    AlertStore.setRgsError = jest.fn();
    AlertStore.checkNeutrinoPeers = jest.fn();
    AlertStore.monitorNeutrinoPeers = jest.fn();
    NodeInfoStore.getNodeInfo = jest.fn(async () => {});
    NodeInfoStore.getNetworkInfo = jest.fn();
    NodeInfoStore.handleGetNodeInfoError = jest.fn();
    BalanceStore.getCombinedBalance = jest.fn(async () => {});
    ChannelsStore.getChannels = jest.fn(async () => {});
    ChannelsStore.getChannelsWithPolling = jest.fn(async () => {});
    view.props.UTXOsStore.listAccounts = jest.fn(async () => {});
    view.props.SyncStore.checkRecoveryStatus = jest.fn();
    view.props.SyncStore.isSyncing = false;
    view.props.ContactStore.loadContacts = jest.fn();
    view.props.NotesStore.loadNoteKeys = jest.fn();
    view.props.UnitsStore.getUnits = jest.fn();
    view.props.SwapStore.fetchAndUpdateSwaps = jest.fn();
    view.props.LSPStore.initFlowLSP = jest.fn();
    view.props.PosStore.getOrders = jest.fn();
    view.props.SpliceStore.stopTracking = jest.fn();
    view.props.SpliceStore.trackSplices = jest.fn();
    view.state = { initialLoad: false, unlocked: true };
    view.setState = (patch: any) => Object.assign(view.state, patch);
    view.processPendingShareIntent = jest.fn();
    view.processPendingGraphSyncPayment = jest.fn();
    const refresh = () => view.getSettingsAndNavigate();
    const runner = new WalletRefreshRunner(settings, () => true, refresh);
    return {
        BackendUtils,
        settings,
        view,
        runner,
        refresh,
        ldk,
        lnd,
        repairMissingChannelEdges,
        LinkingUtils,
        isWipePending,
        Storage,
        restartNeeded,
        expressGraphSync
    };
}

// What Wallets does on selection, once its settings write has committed
const select = (settings: any, index: number) => {
    settings.settings = { ...settings.settings, selectedNode: index };
    settings.implementation = nodes[index].implementation;
    settings.setConnectingStatus(true);
    settings.triggerSettingsRefresh = true;
};

beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const flush = () => new Promise((resolve) => setImmediate(resolve));

it('control: a refresh with no switch connects and clears connecting', async () => {
    const { settings, view, runner, refresh } = setup(1);
    await runner.run(refresh);
    expect(view.props.NodeInfoStore.getNodeInfo).toHaveBeenCalledTimes(1);
    expect(view.props.ChannelsStore.getChannels).toHaveBeenCalledTimes(1);
    expect(settings.connecting).toBe(false);
});

it('follows splices once connected to a backend that can splice', async () => {
    const { BackendUtils, view, runner, refresh } = setup(1);
    BackendUtils.supportsSplicing.mockReturnValue(true);
    await runner.run(refresh);
    expect(view.props.SpliceStore.stopTracking).toHaveBeenCalledTimes(1);
    expect(view.props.SpliceStore.trackSplices).toHaveBeenCalledTimes(1);
    expect(
        view.props.SpliceStore.stopTracking.mock.invocationCallOrder[0]
    ).toBeLessThan(
        view.props.SpliceStore.trackSplices.mock.invocationCallOrder[0]
    );
});

it('does not follow splices on a backend that cannot splice', async () => {
    const { view, runner, refresh } = setup(1);
    await runner.run(refresh);
    expect(view.props.SpliceStore.trackSplices).not.toHaveBeenCalled();
});

it('hands a wipe that did not finish to the Lockscreen before connecting', async () => {
    const { settings, view, refresh, isWipePending } = setup(1);
    isWipePending.mockResolvedValue(true);
    view.props.navigation = { navigate: jest.fn() };
    await refresh();
    expect(view.props.navigation.navigate).toHaveBeenCalledWith('Lockscreen');
    expect(settings.getSettings).not.toHaveBeenCalled();
    expect(view.props.NodeInfoStore.getNodeInfo).not.toHaveBeenCalled();
});

it('a second launch refresh does not connect once the Lockscreen is running the wipe', async () => {
    const { settings, view, refresh, isWipePending } = setup(1);
    // the second check runs while clearAllData() is in progress, which
    // isWipePending() does not report
    isWipePending.mockResolvedValueOnce(true).mockResolvedValue(false);
    view.props.navigation = { navigate: jest.fn() };
    await refresh();
    await refresh();
    expect(view.props.navigation.navigate.mock.calls).toEqual([
        ['Lockscreen'],
        ['Lockscreen']
    ]);
    expect(settings.getSettings).not.toHaveBeenCalled();
    expect(view.props.NodeInfoStore.getNodeInfo).not.toHaveBeenCalled();
});

it('switching away from a loading LDK Node leaves its alerts and connect to the next wallet', async () => {
    const { settings, view, runner, refresh, ldk } = setup(0);
    const ldkStart = deferred<any>();
    ldk.startLdkNodeWallet.mockReturnValue(ldkStart.promise);
    const initial = runner.run(refresh);
    await flush();
    expect(ldk.startLdkNodeWallet).toHaveBeenCalledTimes(1);

    select(settings, 1);
    // dropped: the LDK refresh is still in flight
    expect(runner.run(refresh)).toBeUndefined();
    ldkStart.resolve({ rgsError: 'rgs unreachable' });
    await initial;

    const { AlertStore, NodeInfoStore, ChannelsStore } = view.props;
    expect(AlertStore.setRgsError).not.toHaveBeenCalled();
    expect(ldk.waitForLdkNodeReady).not.toHaveBeenCalled();
    // only B's follow-up clears connecting, after its own reset and connect
    expect(settings.setConnectingStatus.mock.calls).toEqual([[true], [false]]);
    expect(AlertStore.reset).toHaveBeenCalledTimes(2);
    expect(view.props.CashuStore.reset).toHaveBeenCalledTimes(2);
    expect(NodeInfoStore.getNodeInfo).toHaveBeenCalledTimes(1);
    expect(ChannelsStore.getChannels).toHaveBeenCalledTimes(1);
    expect(settings.connecting).toBe(false);
});

// The next wallet's stop() makes the native module reject the old wallet's
// in-flight build with build_cancelled instead of publishing its node
it("a cancelled LDK Node build does not fail the next wallet's connect", async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const { settings, view, runner, refresh, ldk } = setup(0);
    const ldkStart = deferred<any>();
    ldk.startLdkNodeWallet.mockReturnValue(ldkStart.promise);
    const initial = runner.run(refresh);
    await flush();

    select(settings, 1);
    ldkStart.reject(
        Object.assign(
            new Error('The node was stopped before its build finished'),
            { code: 'build_cancelled' }
        )
    );
    await initial;

    expect(settings.error).toBe(false);
    expect(settings.errorMsg).toBe('');
    expect(ldk.waitForLdkNodeReady).not.toHaveBeenCalled();
    expect(settings.setConnectingStatus.mock.calls).toEqual([[true], [false]]);
    expect(view.props.NodeInfoStore.getNodeInfo).toHaveBeenCalledTimes(1);
    expect(settings.connecting).toBe(false);
});

it("a remote node's late failure does not end the next wallet's connect", async () => {
    const { settings, view, runner, refresh } = setup(1);
    const { NodeInfoStore } = view.props;
    const nodeInfo = deferred();
    NodeInfoStore.getNodeInfo
        .mockReturnValueOnce(nodeInfo.promise)
        .mockResolvedValue(undefined);
    const initial = runner.run(refresh);
    await flush();

    select(settings, 3);
    nodeInfo.reject(new Error('request timed out'));
    await initial;

    expect(NodeInfoStore.handleGetNodeInfoError).not.toHaveBeenCalled();
    expect(settings.setConnectingStatus.mock.calls).toEqual([[true], [false]]);
    expect(view.props.AlertStore.reset).toHaveBeenCalledTimes(2);
    expect(NodeInfoStore.getNodeInfo).toHaveBeenCalledTimes(2);
    expect(view.props.ChannelsStore.getChannels).toHaveBeenCalledTimes(1);
    expect(settings.connecting).toBe(false);
});

it('a transient embedded LND retry stops once another wallet is selected', async () => {
    jest.useFakeTimers();
    try {
        const { settings, view, runner, refresh, lnd } = setup(2);
        lnd.startLnd.mockRejectedValueOnce(
            new Error('RPC server is in the process of starting up')
        );
        const initial = runner.run(refresh);
        await jest.advanceTimersByTimeAsync(0);
        expect(lnd.startLnd).toHaveBeenCalledTimes(1);
        // the retry left connecting mode and is sleeping before it redials
        expect(settings.connecting).toBe(false);

        select(settings, 1);
        await jest.advanceTimersByTimeAsync(2000);
        await initial;

        // no redial of the old wallet; B's follow-up connected instead
        expect(lnd.startLnd).toHaveBeenCalledTimes(1);
        expect(settings.setConnectingStatus.mock.calls).toEqual([
            [false],
            [true],
            [false]
        ]);
        expect(view.props.AlertStore.reset).toHaveBeenCalledTimes(2);
        expect(view.props.ChannelsStore.getChannels).toHaveBeenCalledTimes(1);
        expect(settings.connecting).toBe(false);
    } finally {
        jest.useRealTimers();
    }
});

describe('neutrino peer check', () => {
    it('starts once LND is up', async () => {
        const { view, runner, refresh, lnd } = setup(2);
        const started = deferred<any>();
        lnd.startLnd.mockReturnValue(started.promise);
        const run = runner.run(refresh);
        await flush();
        const { monitorNeutrinoPeers } = view.props.AlertStore;
        expect(monitorNeutrinoPeers).not.toHaveBeenCalled();

        started.resolve(undefined);
        await run;

        expect(monitorNeutrinoPeers).toHaveBeenCalledTimes(1);
    });

    it('does not start when LND fails to', async () => {
        const { view, runner, refresh, lnd } = setup(2);
        lnd.startLnd.mockRejectedValue(
            createLndError(LndErrorCode.LND_START_FAILED)
        );

        await runner.run(refresh);

        expect(lnd.startLnd).toHaveBeenCalledTimes(1);
        expect(
            view.props.AlertStore.monitorNeutrinoPeers
        ).not.toHaveBeenCalled();
    });
});

// An unreachable Flow LSP used to throw out of fetchDataCore and skip
// everything after it, including the initial deep link (#4779). The Flow
// setup now runs in LSPStore.initFlowLSP without being awaited
describe('Flow LSP startup', () => {
    it('sets up Flow LSP and still handles the initial deep link', async () => {
        const { view, runner, refresh, LinkingUtils } = setup(1);
        const { LSPStore } = view.props;
        // fails the refresh if fetchDataCore awaits it again
        LSPStore.getLSPInfo = jest.fn(() => Promise.reject());
        view.state.initialLoad = true;
        await runner.run(refresh);

        expect(LSPStore.initFlowLSP).toHaveBeenCalledTimes(1);
        expect(view.state.initialLoad).toBe(false);
        expect(LinkingUtils.handleInitialUrl).toHaveBeenCalledTimes(1);
        expect(LinkingUtils.processPendingDeepLink).toHaveBeenCalledTimes(1);
        expect(view.processPendingGraphSyncPayment).toHaveBeenCalledTimes(1);
    });
});

// Resetting or rebuilding the SQLite graph drops our own channel edges, so
// an embedded LND refresh repairs them once channels load (#4814). bbolt
// graphs and remote nodes never lose them
describe('channel edge repair', () => {
    const run = async (selectedNode: number, isSqlite: boolean | undefined) => {
        const ctx = setup(selectedNode);
        Object.assign(ctx.settings, { isSqlite, lndDir: 'c' });
        await ctx.runner.run(ctx.refresh);
        await flush();
        return ctx;
    };

    it('repairs the SQLite embedded LND wallet after channels load', async () => {
        const { view, repairMissingChannelEdges, settings } = await run(
            2,
            true
        );

        expect(repairMissingChannelEdges).toHaveBeenCalledTimes(1);
        expect(repairMissingChannelEdges).toHaveBeenCalledWith('c');
        expect(
            view.props.ChannelsStore.getChannelsWithPolling.mock
                .invocationCallOrder[0]
        ).toBeLessThan(repairMissingChannelEdges.mock.invocationCallOrder[0]);
        expect(settings.connecting).toBe(false);
    });

    it("falls back to the default 'lnd' directory", async () => {
        const ctx = setup(2);
        Object.assign(ctx.settings, { isSqlite: true, lndDir: undefined });
        await ctx.runner.run(ctx.refresh);
        await flush();

        expect(ctx.repairMissingChannelEdges).toHaveBeenCalledWith('lnd');
    });

    it.each([false, undefined])(
        'skips an embedded LND wallet with isSqlite %p',
        async (isSqlite) => {
            const { view, repairMissingChannelEdges } = await run(2, isSqlite);

            expect(
                view.props.ChannelsStore.getChannelsWithPolling
            ).toHaveBeenCalledTimes(1);
            expect(repairMissingChannelEdges).not.toHaveBeenCalled();
        }
    );

    it.each([
        [0, 'ldk-node'],
        [1, 'lnd'],
        [3, 'cln-rest']
    ])(
        'never repairs on %i (%s), even with a stale isSqlite',
        async (selectedNode) => {
            const { repairMissingChannelEdges } = await run(selectedNode, true);

            expect(repairMissingChannelEdges).not.toHaveBeenCalled();
        }
    );

    it('logs a rejected repair without failing the refresh', async () => {
        const errorSpy = jest
            .spyOn(console, 'error')
            .mockImplementation(() => {});
        const ctx = setup(2);
        Object.assign(ctx.settings, { isSqlite: true, lndDir: 'c' });
        const error = new Error('graph locked');
        ctx.repairMissingChannelEdges.mockRejectedValueOnce(error);

        await ctx.runner.run(ctx.refresh);
        await flush();

        expect(errorSpy).toHaveBeenCalledWith(
            'Channel edge repair failed',
            error
        );
        expect(ctx.view.props.NodeInfoStore.getNodeInfo).toHaveBeenCalledTimes(
            1
        );
        expect(ctx.settings.connecting).toBe(false);
    });

    it('skips the repair when the wallet switched before channels loaded', async () => {
        const ctx = setup(2);
        Object.assign(ctx.settings, { isSqlite: true, lndDir: 'c' });
        const channels = deferred();
        ctx.view.props.ChannelsStore.getChannelsWithPolling.mockReturnValueOnce(
            channels.promise
        );
        const initial = ctx.runner.run(ctx.refresh);
        await flush();
        expect(
            ctx.view.props.ChannelsStore.getChannelsWithPolling
        ).toHaveBeenCalledTimes(1);

        select(ctx.settings, 1);
        channels.resolve();
        await initial;
        await flush();

        expect(ctx.repairMissingChannelEdges).not.toHaveBeenCalled();
    });
});

// protectedNavigation and the WalletHeader controls wait for
// SettingsStore.sessionStarted(). Startup is what makes it true on a wallet
// without a PIN, so these pin that down on the production startup path.
describe('session start', () => {
    it('starts the session on a wallet with no login method', async () => {
        const { settings, runner, refresh } = setup(1, { realLogin: true });
        expect(settings.sessionStarted()).toBe(false);

        await runner.run(refresh);

        expect(settings.loggedIn).toBe(true);
        expect(settings.sessionStarted()).toBe(true);
    });

    it('starts the session on a till with no login method', async () => {
        const { settings, runner, refresh } = setup(1, { realLogin: true });
        settings.settings = {
            ...settings.settings,
            pos: { posEnabled: 'standalone' }
        };

        await runner.run(refresh);

        expect(settings.posStatus).toBe('active');
        expect(settings.sessionStarted()).toBe(true);
    });

    it('leaves the session unstarted and opens the Lockscreen when a PIN is set', async () => {
        const { settings, view, runner, refresh } = setup(1, {
            realLogin: true
        });
        settings.settings = {
            ...settings.settings,
            // a fixed salt: the test env has no native randombytes
            pinVerifier: await deriveVerifier('1234', Buffer.alloc(16, 1))
        };

        await runner.run(refresh);

        expect(settings.loggedIn).toBe(false);
        expect(settings.sessionStarted()).toBe(false);
        expect(view.props.navigation.navigate).toHaveBeenCalledWith(
            'Lockscreen',
            { shareIntentData: undefined }
        );
    });

    // A failed read leaves the defaults (no PIN) in memory. Logging in on
    // them would keep the session unlocked once the next read restores the
    // PIN (#6095).
    it('does not start the session when the settings read failed', async () => {
        const { settings, view, runner, refresh } = setup(1, {
            realLogin: true
        });
        const stored = {
            ...settings.settings,
            pinVerifier: await deriveVerifier('1234', Buffer.alloc(16, 1))
        };
        view.props.navigation.reset = jest.fn();
        jest.spyOn(view, 'fetchData');
        // without the PIN, and with wallets and POS still in memory, so
        // only the failed-read guard keeps them from opening
        settings.settings = {
            ...settings.settings,
            pos: { posEnabled: 'standalone' }
        };
        settings.settingsLoadFailed = true;

        await runner.run(refresh);

        expect(settings.loggedIn).toBe(false);
        expect(settings.sessionStarted()).toBe(false);
        expect(settings.posStatus).toBe('unselected');
        expect(view.fetchData).not.toHaveBeenCalled();
        expect(view.props.navigation.navigate).not.toHaveBeenCalled();
        expect(view.props.navigation.reset).toHaveBeenCalledWith({
            index: 0,
            routes: [{ name: 'IntroSplash' }]
        });

        // the next read succeeds and the PIN is back
        settings.settings = stored;
        settings.settingsLoadFailed = false;

        await runner.run(refresh);

        expect(settings.loggedIn).toBe(false);
        expect(view.props.navigation.navigate).toHaveBeenCalledWith(
            'Lockscreen',
            { shareIntentData: undefined }
        );
    });

    // The shared image is read before the login check, from the app that
    // shared it. A sending app that never serves it must not keep start-up
    // from opening the Lockscreen.
    it('opens the Lockscreen when the shared image is never served', async () => {
        jest.useFakeTimers();
        try {
            jest.spyOn(console, 'error').mockImplementation(() => {});
            let processSharedQRImageFast: any;
            let SHARED_IMAGE_TIMEOUT_MS = 0;
            jest.isolateModules(() => {
                jest.doMock('react-native', () => ({
                    NativeModules: {
                        MobileTools: {
                            takeSharedImageBase64: () => new Promise(() => {})
                        }
                    }
                }));
                jest.doMock('../../stores/Stores', () => ({
                    settingsStore: {
                        externalInputAuthRequired: () => true,
                        settings: {}
                    }
                }));
                ({
                    processSharedQRImageFast,
                    SHARED_IMAGE_TIMEOUT_MS
                } = require('../../utils/ShareIntentProcessor'));
            });
            const { settings, view } = setup(1, {
                realLogin: true,
                processSharedQRImageFast
            });
            settings.settings = {
                ...settings.settings,
                pinVerifier: await deriveVerifier('1234', Buffer.alloc(16, 1))
            };

            const startup = view.getSettingsAndNavigate();
            await jest.advanceTimersByTimeAsync(SHARED_IMAGE_TIMEOUT_MS);
            await startup;

            expect(settings.loggedIn).toBe(false);
            expect(view.props.navigation.navigate).toHaveBeenCalledWith(
                'Lockscreen',
                { shareIntentData: undefined }
            );
        } finally {
            jest.useRealTimers();
        }
    });
});

// The error screen's Retry (retryConnection) reconnects in place, so it has
// to redo the full connect: reset the stores, restart an on-device node and
// clear the connect error
describe('error-screen Retry', () => {
    it('reconnects a remote node after a failed connect', async () => {
        const { settings, view, runner, refresh } = setup(1);
        const { NodeInfoStore } = view.props;
        NodeInfoStore.getNodeInfo
            .mockRejectedValueOnce(new Error('request timed out'))
            .mockResolvedValue(undefined);
        await runner.run(refresh);
        expect(NodeInfoStore.handleGetNodeInfoError).toHaveBeenCalledTimes(1);
        expect(settings.connecting).toBe(false);

        await view.retryConnection();

        expect(NodeInfoStore.getNodeInfo).toHaveBeenCalledTimes(2);
        expect(NodeInfoStore.reset).toHaveBeenCalledTimes(2);
        expect(settings.setConnectingStatus.mock.calls).toEqual([
            [false],
            [true],
            [false]
        ]);
        expect(settings.connecting).toBe(false);
    });

    it('restarts LDK Node and clears the error after a VSS failure', async () => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const { settings, view, runner, refresh, ldk } = setup(0);
        ldk.startLdkNodeWallet
            .mockRejectedValueOnce(
                Object.assign(new Error('VSS unreachable'), {
                    code: 'vss_error'
                })
            )
            .mockResolvedValue({});
        await runner.run(refresh);
        expect(settings.error).toBe(true);
        expect(settings.connecting).toBe(false);

        await view.retryConnection();

        expect(settings.error).toBe(false);
        expect(ldk.stopLdkNode).toHaveBeenCalledTimes(2);
        expect(ldk.startLdkNodeWallet).toHaveBeenCalledTimes(2);
        expect(ldk.waitForLdkNodeReady).toHaveBeenCalledTimes(1);
        expect(settings.connecting).toBe(false);
    });

    it('connects only once during a transient embedded LND retry', async () => {
        jest.useFakeTimers();
        jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const { settings, view, runner, refresh, lnd } = setup(2);
            const { NodeInfoStore } = view.props;
            NodeInfoStore.getNodeInfo
                .mockRejectedValueOnce(
                    new Error('RPC server is in the process of starting up')
                )
                .mockResolvedValue(undefined);
            const initial = runner.run(refresh);
            await jest.advanceTimersByTimeAsync(0);
            expect(NodeInfoStore.getNodeInfo).toHaveBeenCalledTimes(1);
            // the retry left connecting mode, so the error screen and its
            // Retry show while it sleeps before redialing
            expect(settings.connecting).toBe(false);

            await view.retryConnection();

            // Retry connected right away, without waiting out the backoff
            expect(lnd.startLnd).toHaveBeenCalledTimes(2);
            expect(NodeInfoStore.getNodeInfo).toHaveBeenCalledTimes(2);
            expect(settings.connecting).toBe(false);

            await jest.advanceTimersByTimeAsync(2000);
            await initial;

            // the queued retry stopped instead of restarting LND again
            expect(lnd.startLnd).toHaveBeenCalledTimes(2);
            expect(NodeInfoStore.getNodeInfo).toHaveBeenCalledTimes(2);
            expect(settings.setConnectingStatus.mock.calls).toEqual([
                [false],
                [true],
                [false]
            ]);
            expect(view.props.AlertStore.reset).toHaveBeenCalledTimes(2);
            expect(settings.connecting).toBe(false);
        } finally {
            jest.useRealTimers();
        }
    });
});

// Wallet.handleFocus syncs CDK balances and checks pending ecash items. After
// a wallet switch the focus from popTo('Wallet') arrives before the connect
// runs CashuStore.reset(), while cdkInitialized is still true from the
// outgoing wallet and native CDK still holds that wallet's handles. Uses the
// production CashuStore methods with native CDK controlled.
describe('Cashu work on focus', () => {
    const MINT_A = 'https://mint.a';

    const cashuSetup = (selectedNode: number) => {
        const ctx = setup(selectedNode);
        ctx.BackendUtils.supportsCashuWallet = () => true;
        ctx.settings.settings = {
            ...ctx.settings.settings,
            ecash: { enableCashu: true }
        };
        const CashuDevKit = {
            getBalances: jest.fn(async () => ({ [MINT_A]: 500 })),
            getTotalBalance: jest.fn(async () => 500)
        };
        const Cashu = sourceMethods(
            'stores/CashuStore.ts',
            'CashuStore',
            [
                'normalizeMintUrl',
                'syncCDKBalances',
                'checkPendingItems',
                'checkSentTokensSpentStatus',
                'reset'
            ],
            {
                CashuDevKit,
                runWhenIdle: (fn: () => unknown) => fn(),
                activityStore: {
                    getSortedActivity: jest.fn(),
                    refreshActivity: jest.fn(async () => {})
                }
            }
        );
        const cashu = new Cashu();
        // the selected wallet's CDK is initialized and has a pending invoice
        Object.assign(cashu, {
            cdkInitialized: true,
            mintUrls: [MINT_A],
            invoices: [
                {
                    quote: 'quote-a',
                    mintUrl: MINT_A,
                    isPaid: false,
                    isExpired: false
                }
            ],
            sentTokens: [],
            addedMintsCache: new Map(),
            mintInfoCache: new Map(),
            sagaRecoveryDone: new Set(),
            sagaRecoveryAttempts: new Map(),
            sagaRecoveryLastAttempt: new Map(),
            walletSession: 0,
            // each of these reaches native CDK
            checkInvoicePaid: jest.fn(async () => {}),
            checkTokenSpent: jest.fn(async () => false),
            reconcilePendingMelts: jest.fn(async () => {}),
            recoverIncompleteSagas: jest.fn(async () => {}),
            clearInvoice: jest.fn(),
            clearPaymentResult: jest.fn(),
            stopConnectivityMonitoring: jest.fn(),
            initializeWallets: jest.fn(async () => {
                cashu.cdkInitialized = true;
            }),
            checkAndSweepMints: jest.fn(),
            checkAndShowUpgradeModal: jest.fn()
        });
        jest.spyOn(cashu, 'reset');
        Object.assign(ctx.view, {
            refreshRunner: ctx.runner,
            handleBackButton: () => false,
            tabNavigationRef: { current: null }
        });
        ctx.view.props.CashuStore = cashu;
        // the selected wallet finished connecting
        ctx.settings.connecting = false;
        const run = jest.spyOn(ctx.runner, 'run');
        return { ...ctx, cashu, CashuDevKit, run };
    };

    it("does not touch the outgoing wallet's CDK when focus follows a switch", async () => {
        const { settings, view, cashu, CashuDevKit, run } = cashuSetup(0);
        select(settings, 4);
        Object.assign(settings, { ldkMnemonic: 'm2', ldkNodeDir: 'e' });

        view.handleFocus();
        // the focus started the connect to the selected wallet
        expect(run).toHaveBeenCalledTimes(1);
        await run.mock.results[0].value;
        await flush();

        expect(CashuDevKit.getBalances).not.toHaveBeenCalled();
        expect(CashuDevKit.getTotalBalance).not.toHaveBeenCalled();
        expect(cashu.checkInvoicePaid).not.toHaveBeenCalled();
        expect(cashu.checkTokenSpent).not.toHaveBeenCalled();
        expect(cashu.reconcilePendingMelts).not.toHaveBeenCalled();
        expect(cashu.recoverIncompleteSagas).not.toHaveBeenCalled();
        // the connect reset CashuStore and initialized the selected wallet
        expect(cashu.reset).toHaveBeenCalledTimes(1);
        expect(cashu.clearPaymentResult).toHaveBeenCalledTimes(1);
        expect(cashu.initializeWallets).toHaveBeenCalledTimes(1);
        expect(cashu.mintBalances).toEqual({});
        expect(cashu.cdkInitialized).toBe(true);
        expect(settings.connecting).toBe(false);
    });

    it('syncs balances and checks pending items on a focus with no switch', async () => {
        const { view, cashu, CashuDevKit, run } = cashuSetup(0);

        view.handleFocus();
        await flush();

        expect(run).not.toHaveBeenCalled();
        expect(CashuDevKit.getBalances).toHaveBeenCalledTimes(1);
        expect(CashuDevKit.getTotalBalance).toHaveBeenCalledTimes(1);
        expect(cashu.mintBalances).toEqual({ [MINT_A]: 500 });
        expect(cashu.checkInvoicePaid).toHaveBeenCalledWith('quote-a', MINT_A);
        expect(cashu.reconcilePendingMelts).toHaveBeenCalledTimes(1);
        expect(cashu.recoverIncompleteSagas).toHaveBeenCalledTimes(1);
        expect(cashu.reset).not.toHaveBeenCalled();
    });

    it('syncs on a settings refresh that does not reconnect', async () => {
        const { settings, view, CashuDevKit, cashu, run } = cashuSetup(0);
        settings.triggerSettingsRefresh = true;

        view.handleFocus();
        await run.mock.results[0].value;
        await flush();

        expect(CashuDevKit.getBalances).toHaveBeenCalledTimes(1);
        expect(cashu.checkInvoicePaid).toHaveBeenCalledWith('quote-a', MINT_A);
        expect(cashu.reset).not.toHaveBeenCalled();
    });
});

// A restored wallet's pending recovery (fetching its channel backup) must
// survive other wallets connecting in between, or the restored wallet later
// starts as an ordinary wallet without its channels
describe('recovery after a restore from seed', () => {
    const run = async (
        selectedNode: number,
        recoverySettings: Record<string, any>,
        recoverError?: Error,
        storeState: Record<string, any> = {},
        // Settings another write puts in place just before the first
        // update of this connect runs
        landsFirst?: Record<string, any>
    ) => {
        const ctx = setup(selectedNode);
        Object.assign(ctx.settings, {
            lndDir: 'c',
            ldkNodeDir: 'a',
            ...storeState
        });
        ctx.view.props.SyncStore.startSyncing = jest.fn();
        if (nodes[selectedNode].implementation === 'ldk-node') {
            ctx.settings.lndDir = undefined;
        }
        ctx.settings.settings = {
            ...ctx.settings.settings,
            ...recoverySettings
        };
        ctx.settings.updateSettings = jest.fn(async (patch: any) => {
            if (landsFirst) {
                ctx.settings.settings = {
                    ...ctx.settings.settings,
                    ...landsFirst
                };
                landsFirst = undefined;
            }
            const update =
                typeof patch === 'function'
                    ? patch(ctx.settings.settings)
                    : patch;
            ctx.settings.settings = { ...ctx.settings.settings, ...update };
            return ctx.settings.settings;
        });
        const { ChannelBackupStore } = ctx.view.props;
        ChannelBackupStore.recoverStaticChannelBackup = jest.fn(async () => {
            if (recoverError) throw recoverError;
        });
        ChannelBackupStore.initSubscribeChannelEvents = jest.fn();
        jest.spyOn(console, 'error').mockImplementation(() => {});
        await ctx.runner.run(ctx.refresh);
        await flush();
        const { recovery, recoveryWalletDirs } = ctx.settings.settings;
        return { ...ctx, recovery, recoveryWalletDirs, ChannelBackupStore };
    };

    it('an LDK Node wallet leaves the pending recovery of another wallet', async () => {
        const { recovery, recoveryWalletDirs } = await run(0, {
            recovery: true,
            recoveryWalletDirs: ['c']
        });
        expect(recovery).toBe(true);
        expect(recoveryWalletDirs).toEqual(['c']);
    });

    it('a restored LDK Node wallet clears only its own entry', async () => {
        const { recovery, recoveryWalletDirs } = await run(0, {
            recovery: true,
            recoveryWalletDirs: ['c', 'a']
        });
        expect(recovery).toBe(true);
        expect(recoveryWalletDirs).toEqual(['c']);
    });

    it('a restored embedded LND wallet recovers and clears only its own entry', async () => {
        const { lnd, ChannelBackupStore, recovery, recoveryWalletDirs } =
            await run(2, { recovery: true, recoveryWalletDirs: ['c', 'x'] });
        expect(lnd.startLnd).toHaveBeenCalledWith(
            expect.objectContaining({ isRecovery: true })
        );
        expect(
            ChannelBackupStore.recoverStaticChannelBackup
        ).toHaveBeenCalledTimes(1);
        expect(recovery).toBe(true);
        expect(recoveryWalletDirs).toEqual(['x']);
    });

    it('an embedded LND wallet that was not restored starts normally', async () => {
        const { lnd, ChannelBackupStore, recovery, recoveryWalletDirs } =
            await run(2, { recovery: true, recoveryWalletDirs: ['x'] });
        expect(lnd.startLnd).toHaveBeenCalledWith(
            expect.objectContaining({ isRecovery: false })
        );
        expect(
            ChannelBackupStore.recoverStaticChannelBackup
        ).not.toHaveBeenCalled();
        expect(recovery).toBe(true);
        expect(recoveryWalletDirs).toEqual(['x']);
    });

    it('keeps a failed recovery pending for the restored wallet', async () => {
        const { recovery, recoveryWalletDirs } = await run(
            2,
            { recovery: true, recoveryWalletDirs: ['c'] },
            new Error('No backup server reachable')
        );
        expect(recovery).toBe(true);
        expect(recoveryWalletDirs).toEqual(['c']);
    });

    it("stops another wallet's running daemon before starting a restored wallet", async () => {
        const { lnd, ChannelBackupStore, recoveryWalletDirs } = await run(
            2,
            { recovery: true, recoveryWalletDirs: ['c'] },
            undefined,
            { embeddedLndStarted: true, justCreatedNodeDir: undefined }
        );
        expect(lnd.stopLnd).toHaveBeenCalledTimes(1);
        expect(lnd.stopLnd.mock.invocationCallOrder[0]).toBeLessThan(
            lnd.startLnd.mock.invocationCallOrder[0]
        );
        expect(lnd.startLnd).toHaveBeenCalledWith(
            expect.objectContaining({ lndDir: 'c', isRecovery: true })
        );
        expect(
            ChannelBackupStore.recoverStaticChannelBackup
        ).toHaveBeenCalledTimes(1);
        expect(recoveryWalletDirs).toBeUndefined();
    });

    it('keeps the daemon a restore just started and still recovers', async () => {
        const { lnd, ChannelBackupStore, settings, recoveryWalletDirs } =
            await run(
                2,
                { recovery: true, recoveryWalletDirs: ['c'] },
                undefined,
                {
                    embeddedLndStarted: true,
                    justCreatedNodeDir: 'c'
                }
            );
        expect(lnd.stopLnd).not.toHaveBeenCalled();
        expect(lnd.startLnd).not.toHaveBeenCalled();
        expect(settings.justCreatedNodeDir).toBeUndefined();
        expect(
            ChannelBackupStore.recoverStaticChannelBackup
        ).toHaveBeenCalledTimes(1);
        expect(recoveryWalletDirs).toBeUndefined();
    });

    it.each([
        ['a backup was recovered', undefined, true],
        ['the server has no backup', 'No backup found', true],
        ['the recovery failed', 'Auth response status code: 503', false]
    ])(
        'a restored embedded LND wallet when %s',
        async (_case, recoverError, backupsStart) => {
            const { ChannelBackupStore, recoveryWalletDirs } = await run(
                2,
                {
                    recovery: true,
                    recoveryWalletDirs: ['c'],
                    automaticDisasterRecoveryBackup: true
                },
                recoverError ? new Error(recoverError) : undefined
            );

            // after a failed recovery, the next launch tries again and
            // nothing is uploaded that could replace the backup still to
            // be recovered
            expect(recoveryWalletDirs).toEqual(
                backupsStart ? undefined : ['c']
            );
            expect(
                ChannelBackupStore.initSubscribeChannelEvents
            ).toHaveBeenCalledTimes(backupsStart ? 1 : 0);
        }
    );

    describe('flag written by a version without the wallet list', () => {
        it('is bound to the embedded LND wallet that connects first', async () => {
            const { ChannelBackupStore, recovery, recoveryWalletDirs } =
                await run(
                    2,
                    { recovery: true },
                    new Error('No backup server reachable')
                );
            expect(
                ChannelBackupStore.recoverStaticChannelBackup
            ).toHaveBeenCalledTimes(1);
            expect(recovery).toBe(true);
            expect(recoveryWalletDirs).toEqual(['c']);
        });

        it('is bound to and cleared by an LDK Node wallet that connects first', async () => {
            const { recovery, recoveryWalletDirs } = await run(0, {
                recovery: true
            });
            expect(recovery).toBe(false);
            expect(recoveryWalletDirs).toBeUndefined();
        });

        it("is not taken when another wallet's binding lands first", async () => {
            const {
                lnd,
                ChannelBackupStore,
                settings,
                recovery,
                recoveryWalletDirs
            } = await run(
                2,
                { recovery: true },
                undefined,
                {},
                {
                    recoveryWalletDirs: ['other']
                }
            );
            expect(lnd.startLnd).toHaveBeenCalledWith(
                expect.objectContaining({ lndDir: 'c', isRecovery: false })
            );
            expect(
                ChannelBackupStore.recoverStaticChannelBackup
            ).not.toHaveBeenCalled();
            expect(settings.updateSettings).toHaveBeenCalledTimes(1);
            expect(recovery).toBe(true);
            expect(recoveryWalletDirs).toEqual(['other']);
        });

        it('is left alone by a remote wallet', async () => {
            const { recovery, recoveryWalletDirs } = await run(1, {
                recovery: true
            });
            expect(recovery).toBe(true);
            expect(recoveryWalletDirs).toBeUndefined();
        });
    });
});

describe('a node left running by a wallet creation or restore', () => {
    const connect = async (
        selectedNode: number,
        justCreatedNodeDir: string
    ) => {
        const { settings, view, runner, refresh, ldk, lnd } =
            setup(selectedNode);
        Object.assign(settings, {
            lndDir: 'c',
            embeddedLndStarted: true,
            justCreatedNodeDir
        });
        view.props.SyncStore.startSyncing = jest.fn();
        await runner.run(refresh);
        expect(settings.justCreatedNodeDir).toBeUndefined();
        expect(settings.connecting).toBe(false);
        return { ldk, lnd };
    };

    it("starts an LDK Node wallet with its network's 0-conf peers", async () => {
        const { settings, runner, refresh, ldk } = setup(0);
        settings.ldkNetwork = 'regtest';
        ldk.startLdkNodeWallet.mockResolvedValue({});
        const lspConfig = { lsps1Pubkey: '', lsps1Host: '' };
        getLspConfigForNetwork.mockReturnValueOnce(lspConfig);
        getTrustedZeroConfPeers.mockReturnValueOnce(['peer-for-regtest']);

        await runner.run(refresh);

        expect(getLspConfigForNetwork).toHaveBeenLastCalledWith(
            settings.settings,
            'regtest'
        );
        expect(getTrustedZeroConfPeers).toHaveBeenLastCalledWith(lspConfig);
        expect(ldk.startLdkNodeWallet).toHaveBeenCalledWith(
            expect.objectContaining({
                lsps1Config: undefined,
                trustedPeers0conf: ['peer-for-regtest']
            })
        );
    });

    it('is reused for its own LDK Node wallet', async () => {
        const { ldk } = await connect(0, 'a');
        expect(ldk.stopLdkNode).not.toHaveBeenCalled();
        expect(ldk.startLdkNodeWallet).toHaveBeenCalledWith(
            expect.objectContaining({ nodeDir: 'a', skipInit: true })
        );
    });

    it.each(['created', 'c'])(
        'is replaced for another LDK Node wallet (left by %s)',
        async (justCreatedNodeDir) => {
            const { ldk } = await connect(0, justCreatedNodeDir);
            expect(ldk.stopLdkNode).toHaveBeenCalledTimes(1);
            expect(ldk.startLdkNodeWallet).toHaveBeenCalledWith(
                expect.objectContaining({ nodeDir: 'a', skipInit: false })
            );
        }
    );

    it('is reused for its own embedded LND wallet', async () => {
        const { lnd } = await connect(2, 'c');
        expect(lnd.stopLnd).not.toHaveBeenCalled();
        expect(lnd.initializeLnd).not.toHaveBeenCalled();
        expect(lnd.startLnd).not.toHaveBeenCalled();
    });

    it.each(['created', 'a'])(
        'is replaced for another embedded LND wallet (left by %s)',
        async (justCreatedNodeDir) => {
            const { lnd } = await connect(2, justCreatedNodeDir);
            expect(lnd.stopLnd).toHaveBeenCalledTimes(1);
            expect(lnd.initializeLnd).toHaveBeenCalledWith(
                expect.objectContaining({ lndDir: 'c' })
            );
            expect(lnd.startLnd).toHaveBeenCalledWith(
                expect.objectContaining({ lndDir: 'c' })
            );
        }
    );
});

it.each([
    [{ lndDirs: ['c', 'other'], lndDir: 'other' }, true],
    [{ lndDirs: ['other', 'c'], lndDir: 'c' }, true],
    // written by versions that could lock only one wallet
    [{ lndDir: 'c' }, true],
    [{ lndDirs: ['other'], lndDir: 'other' }, false],
    [{ lndDir: 'other' }, false]
])(
    'migration lock %j: embedded LND wallet "c" locked = %s',
    async (record, locked) => {
        const { settings, view, runner, refresh, lnd, Storage } = setup(2);
        settings.lndDir = 'c';
        Storage.getItem.mockResolvedValue(
            JSON.stringify({ migrationStatus: true, ...record })
        );
        await runner.run(refresh);
        expect(view.state.isChannelMigrating).toBe(locked);
        expect(settings.setChannelMigrating).toHaveBeenLastCalledWith(locked);
        expect(lnd.startLnd).toHaveBeenCalledTimes(locked ? 0 : 1);
    }
);

// A pending seed restore recovers its channel backup on the connect. A
// refresh while the node syncs leaves it for later. The skip used to read
// the sync state from before the connect reset SyncStore, so a reconnect
// during a restore's sync returned before clearing connecting (#5583)
describe('pending recovery on embedded LND', () => {
    const setupRecovery = () => {
        const ctx = setup(2);
        jest.spyOn(console, 'error').mockImplementation(() => {});
        ctx.settings.lndDir = 'c';
        Object.assign(ctx.settings.settings, {
            recovery: true,
            recoveryWalletDirs: ['c'],
            automaticDisasterRecoveryBackup: true
        });
        ctx.settings.updateSettings = jest.fn(async (patch: any) => {
            const update =
                typeof patch === 'function'
                    ? patch(ctx.settings.settings)
                    : patch;
            ctx.settings.settings = { ...ctx.settings.settings, ...update };
            return ctx.settings.settings;
        });
        const { SyncStore, ChannelBackupStore } = ctx.view.props;
        // the previous connect's sync loop is still running
        SyncStore.isSyncing = true;
        SyncStore.reset = jest.fn(() => (SyncStore.isSyncing = false));
        // startLnd starts the sync loop once RPC is ready
        ctx.lnd.startLnd.mockImplementation(async () => {
            SyncStore.isSyncing = true;
        });
        ChannelBackupStore.recoverStaticChannelBackup = jest.fn(async () => {});
        ChannelBackupStore.initSubscribeChannelEvents = jest.fn();
        return ctx;
    };

    it('a reconnect while the previous sync runs recovers and ends the connect', async () => {
        const { settings, view, runner, refresh } = setupRecovery();
        const { ChannelBackupStore } = view.props;

        await runner.run(refresh);

        expect(settings.connecting).toBe(false);
        expect(
            ChannelBackupStore.recoverStaticChannelBackup
        ).toHaveBeenCalledTimes(1);
        expect(settings.updateSettings).toHaveBeenCalledTimes(1);
        expect(settings.settings.recovery).toBe(false);
        expect(settings.settings.recoveryWalletDirs).toBeUndefined();
        expect(
            ChannelBackupStore.initSubscribeChannelEvents
        ).toHaveBeenCalledTimes(1);
        expect(view.props.LSPStore.initFlowLSP).toHaveBeenCalledTimes(1);
    });

    it('a refresh while the node syncs skips the recovery and still finishes', async () => {
        const { settings, view, runner, refresh, LinkingUtils } =
            setupRecovery();
        const { ChannelBackupStore } = view.props;
        settings.connecting = false;

        await runner.run(refresh);

        expect(
            ChannelBackupStore.recoverStaticChannelBackup
        ).not.toHaveBeenCalled();
        expect(settings.updateSettings).not.toHaveBeenCalled();
        expect(
            ChannelBackupStore.initSubscribeChannelEvents
        ).not.toHaveBeenCalled();
        expect(view.props.LSPStore.initFlowLSP).toHaveBeenCalledTimes(1);
        expect(LinkingUtils.processPendingDeepLink).toHaveBeenCalledTimes(1);
        expect(settings.connecting).toBe(false);
    });

    it('a refresh after the sync finished recovers', async () => {
        const { settings, view, runner, refresh } = setupRecovery();
        settings.connecting = false;
        view.props.SyncStore.isSyncing = false;

        await runner.run(refresh);

        expect(
            view.props.ChannelBackupStore.recoverStaticChannelBackup
        ).toHaveBeenCalledTimes(1);
        expect(settings.updateSettings).toHaveBeenCalledTimes(1);
        expect(settings.settings.recovery).toBe(false);
        expect(settings.settings.recoveryWalletDirs).toBeUndefined();
    });

    it('a recovery superseded by a wallet switch writes nothing', async () => {
        const { settings, view, runner, refresh } = setupRecovery();
        const { ChannelBackupStore } = view.props;
        const recover = deferred();
        ChannelBackupStore.recoverStaticChannelBackup.mockReturnValueOnce(
            recover.promise
        );
        const initial = runner.run(refresh);
        await flush();
        expect(
            ChannelBackupStore.recoverStaticChannelBackup
        ).toHaveBeenCalledTimes(1);

        select(settings, 1);
        recover.resolve();
        await initial;

        expect(settings.updateSettings).not.toHaveBeenCalled();
        expect(
            ChannelBackupStore.initSubscribeChannelEvents
        ).not.toHaveBeenCalled();
        // only the remote wallet's follow-up connect clears connecting
        expect(settings.setConnectingStatus.mock.calls).toEqual([
            [true],
            [false]
        ]);
        expect(settings.connecting).toBe(false);
    });
});

// An embedded LND connect that fails without any store setting an error
// used to end with connecting false and no error, so the wallet showed
// neither data nor the error screen's Retry (pull-to-refresh needs data)
describe('embedded LND connect failure', () => {
    const fails = async (arrange: (ctx: ReturnType<typeof setup>) => void) => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const ctx = setup(2);
        arrange(ctx);
        await ctx.runner.run(ctx.refresh);
        return ctx;
    };

    it.each([
        [
            'initializeLnd throws',
            ({ lnd }: ReturnType<typeof setup>) =>
                lnd.initializeLnd.mockRejectedValueOnce(
                    new Error('lnd.conf write failed')
                ),
            'lnd.conf write failed'
        ],
        [
            'startLnd fails with a fatal error',
            ({ lnd }: ReturnType<typeof setup>) =>
                lnd.startLnd.mockRejectedValueOnce(
                    new Error('unable to open wallet db')
                ),
            'unable to open wallet db'
        ],
        [
            'RPC does not become ready in time',
            ({ lnd }: ReturnType<typeof setup>) =>
                lnd.waitForRpcReady.mockRejectedValueOnce(
                    createLndError(
                        LndErrorCode.RPC_READY_TIMEOUT,
                        'Timeout: 30000ms'
                    )
                ),
            'RPC did not become ready in time. Please try again. Timeout: 30000ms'
        ],
        [
            'RPC fails after the wallet was just created',
            ({ settings, lnd }: ReturnType<typeof setup>) => {
                settings.lndDir = 'c';
                settings.justCreatedNodeDir = 'c';
                lnd.waitForRpcReady.mockRejectedValueOnce(
                    new Error('unexpected EOF')
                );
            },
            'unexpected EOF'
        ]
    ])('shows the error and Retry when %s', async (_case, arrange, msg) => {
        const { settings } = await fails(arrange);

        expect(settings.error).toBe(true);
        expect(settings.errorMsg).toBe(msg);
        expect(settings.connecting).toBe(false);
    });

    it.each([LndErrorCode.LND_START_FAILED, LndErrorCode.LND_READY_TIMEOUT])(
        'shows the error and Retry next to the restart prompt on %s',
        async (code) => {
            const { settings, restartNeeded } = await fails(({ lnd }) =>
                lnd.startLnd.mockRejectedValueOnce(createLndError(code))
            );

            // on iOS the prompt only has an OK button
            expect(restartNeeded).toHaveBeenCalledWith(true);
            expect(settings.error).toBe(true);
            expect(settings.errorMsg).toBe(
                getErrorMessage(createLndError(code))
            );
            expect(settings.connecting).toBe(false);
        }
    );

    it('shows the error and Retry once the transient retries run out', async () => {
        jest.useFakeTimers();
        try {
            const { settings, lnd } = await (async () => {
                jest.spyOn(console, 'error').mockImplementation(() => {});
                const ctx = setup(2);
                ctx.lnd.startLnd.mockRejectedValue(
                    new Error('RPC server is in the process of starting up')
                );
                const initial = ctx.runner.run(ctx.refresh);
                // 2 + 4 + 8 + 16 + 32 seconds of backoff
                await jest.advanceTimersByTimeAsync(62000);
                await initial;
                return ctx;
            })();

            expect(lnd.startLnd).toHaveBeenCalledTimes(6);
            expect(settings.error).toBe(true);
            expect(settings.errorMsg).toBe(
                'RPC server is in the process of starting up'
            );
            expect(settings.connecting).toBe(false);
        } finally {
            jest.useRealTimers();
        }
    });

    it('keeps the error a store already shows', async () => {
        const { settings } = await fails(({ view }) => {
            const { NodeInfoStore } = view.props;
            NodeInfoStore.getNodeInfo.mockImplementationOnce(async () => {
                NodeInfoStore.error = true;
                throw new Error('permission denied');
            });
        });

        expect(settings.error).toBe(false);
        expect(settings.connecting).toBe(false);
    });

    it('a failure after a wallet switch leaves the next wallet alone', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const { settings, view, runner, refresh, lnd } = setup(2);
        const start = deferred();
        lnd.startLnd.mockReturnValueOnce(start.promise);
        const initial = runner.run(refresh);
        await flush();
        expect(lnd.startLnd).toHaveBeenCalledTimes(1);

        select(settings, 1);
        start.reject(new Error('unable to open wallet db'));
        await initial;

        expect(settings.error).toBe(false);
        expect(settings.errorMsg).toBe('');
        expect(view.props.ChannelsStore.getChannels).toHaveBeenCalledTimes(1);
        expect(settings.connecting).toBe(false);
    });
});

describe('cross-implementation embedded-node teardown (W3)', () => {
    it('stops running embedded LND before starting LDK Node', async () => {
        const { settings, runner, refresh, lnd, ldk } = setup(0);
        settings.embeddedLndStarted = true;

        await runner.run(refresh);

        expect(lnd.stopLnd).toHaveBeenCalledTimes(1);
        expect(settings.embeddedLndStarted).toBe(false);
        expect(settings.ldkNodeStarted).toBe(true);
        expect(lnd.stopLnd.mock.invocationCallOrder[0]).toBeLessThan(
            ldk.startLdkNodeWallet.mock.invocationCallOrder[0]
        );
    });

    it('stops running embedded LND when switching to a remote wallet', async () => {
        const { settings, view, runner, refresh, lnd, ldk } = setup(1);
        settings.embeddedLndStarted = true;

        await runner.run(refresh);

        expect(lnd.stopLnd).toHaveBeenCalledTimes(1);
        expect(ldk.stopLdkNode).not.toHaveBeenCalled();
        expect(settings.embeddedLndStarted).toBe(false);
        expect(view.props.NodeInfoStore.getNodeInfo).toHaveBeenCalledTimes(1);
        expect(settings.connecting).toBe(false);
    });

    it('stops running LDK Node before starting embedded LND', async () => {
        const { settings, runner, refresh, lnd, ldk } = setup(2);
        settings.ldkNodeStarted = true;

        await runner.run(refresh);

        expect(ldk.stopLdkNode).toHaveBeenCalledTimes(1);
        expect(settings.ldkNodeStarted).toBe(false);
        expect(ldk.stopLdkNode.mock.invocationCallOrder[0]).toBeLessThan(
            lnd.initializeLnd.mock.invocationCallOrder[0]
        );
    });

    it('stops running LDK Node when switching to a remote wallet', async () => {
        const { settings, view, runner, refresh, lnd, ldk } = setup(1);
        settings.ldkNodeStarted = true;

        await runner.run(refresh);

        expect(ldk.stopLdkNode).toHaveBeenCalledTimes(1);
        expect(lnd.stopLnd).not.toHaveBeenCalled();
        expect(settings.ldkNodeStarted).toBe(false);
        expect(view.props.NodeInfoStore.getNodeInfo).toHaveBeenCalledTimes(1);
        expect(settings.connecting).toBe(false);
    });

    it('stops running embedded LND while still reusing a just-created LDK Node', async () => {
        const { settings, runner, refresh, lnd, ldk } = setup(0);
        settings.embeddedLndStarted = true;
        settings.justCreatedNodeDir = 'a';

        await runner.run(refresh);

        expect(lnd.stopLnd).toHaveBeenCalledTimes(1);
        expect(ldk.stopLdkNode).not.toHaveBeenCalled();
        expect(ldk.startLdkNodeWallet).toHaveBeenCalledWith(
            expect.objectContaining({ nodeDir: 'a', skipInit: true })
        );
        expect(settings.embeddedLndStarted).toBe(false);
        expect(settings.ldkNodeStarted).toBe(true);
    });

    it('does not call stopLnd or stopLdkNode on a remote connect when neither daemon is running', async () => {
        const { settings, runner, refresh, lnd, ldk } = setup(1);

        await runner.run(refresh);

        expect(lnd.stopLnd).not.toHaveBeenCalled();
        expect(ldk.stopLdkNode).not.toHaveBeenCalled();
        expect(settings.connecting).toBe(false);
    });

    it('aborts startup if another wallet is selected while stopping outgoing embedded LND', async () => {
        const { settings, view, runner, refresh, lnd, ldk } = setup(0);
        settings.embeddedLndStarted = true;
        const stopping = deferred();
        lnd.stopLnd.mockReturnValueOnce(stopping.promise);

        const initial = runner.run(refresh);
        await flush();
        expect(lnd.stopLnd).toHaveBeenCalledTimes(1);

        select(settings, 1);
        stopping.resolve();
        await initial;

        expect(ldk.stopLdkNode).not.toHaveBeenCalled();
        expect(ldk.startLdkNodeWallet).not.toHaveBeenCalled();
        expect(settings.embeddedLndStarted).toBe(false);
        expect(view.props.ChannelsStore.getChannels).toHaveBeenCalledTimes(1);
        expect(settings.connecting).toBe(false);
    });

    it('keeps embeddedLndStarted set if stopLnd throws so a later switch retries teardown', async () => {
        const { settings, runner, refresh, lnd } = setup(1);
        settings.embeddedLndStarted = true;
        lnd.stopLnd.mockRejectedValueOnce(new Error('stop timed out'));

        await runner.run(refresh);

        expect(lnd.stopLnd).toHaveBeenCalledTimes(1);
        expect(settings.embeddedLndStarted).toBe(true);
    });

    it('keeps embeddedLndStarted set when stopLnd clears it and then times out', async () => {
        const { settings, runner, refresh, lnd } = setup(1);
        settings.embeddedLndStarted = true;
        // stopLnd clears the flag after killLnd, before its shutdown poll
        lnd.stopLnd.mockImplementationOnce(async () => {
            settings.embeddedLndStarted = false;
            throw new Error('LND failed to stop after 10 attempts');
        });

        await runner.run(refresh);

        expect(lnd.stopLnd).toHaveBeenCalledTimes(1);
        expect(settings.embeddedLndStarted).toBe(true);
    });

    it('rebuilds a just-created LDK Node that a remote switch stopped', async () => {
        const { settings, runner, refresh, ldk } = setup(1);
        settings.ldkNodeStarted = true;
        settings.justCreatedNodeDir = 'a';

        await runner.run(refresh);
        expect(ldk.stopLdkNode).toHaveBeenCalledTimes(1);

        select(settings, 0);
        await runner.run(refresh);

        expect(ldk.stopLdkNode).toHaveBeenCalledTimes(2);
        expect(ldk.startLdkNodeWallet).toHaveBeenCalledWith(
            expect.objectContaining({ nodeDir: 'a', skipInit: false })
        );
    });

    it('restarts a just-created embedded LND that a remote switch stopped', async () => {
        const { settings, runner, refresh, lnd } = setup(1);
        Object.assign(settings, {
            lndDir: 'c',
            embeddedLndStarted: true,
            justCreatedNodeDir: 'c'
        });

        await runner.run(refresh);
        expect(lnd.stopLnd).toHaveBeenCalledTimes(1);

        select(settings, 2);
        await runner.run(refresh);

        expect(lnd.initializeLnd).toHaveBeenCalledTimes(1);
        expect(lnd.startLnd).toHaveBeenCalledWith(
            expect.objectContaining({ lndDir: 'c' })
        );
    });

    it('restarts a just-created embedded LND whose remote switch was superseded mid-stop', async () => {
        const { settings, runner, refresh, lnd } = setup(1);
        Object.assign(settings, {
            lndDir: 'c',
            embeddedLndStarted: true,
            justCreatedNodeDir: 'c'
        });
        const stopping = deferred();
        lnd.stopLnd.mockReturnValueOnce(stopping.promise);

        const initial = runner.run(refresh);
        await flush();
        select(settings, 2);
        stopping.resolve();
        await initial;

        expect(lnd.initializeLnd).toHaveBeenCalledTimes(1);
        expect(lnd.startLnd).toHaveBeenCalledWith(
            expect.objectContaining({ lndDir: 'c' })
        );
    });

    it('rebuilds a just-created LDK Node whose embedded LND switch was superseded mid-stop', async () => {
        const { settings, runner, refresh, lnd, ldk } = setup(2);
        Object.assign(settings, {
            lndDir: 'c',
            ldkNodeStarted: true,
            justCreatedNodeDir: 'a'
        });
        const stopping = deferred();
        ldk.stopLdkNode.mockReturnValueOnce(stopping.promise);

        const initial = runner.run(refresh);
        await flush();
        select(settings, 0);
        stopping.resolve();
        await initial;

        expect(lnd.initializeLnd).not.toHaveBeenCalled();
        expect(ldk.startLdkNodeWallet).toHaveBeenCalledTimes(1);
        expect(ldk.startLdkNodeWallet).toHaveBeenCalledWith(
            expect.objectContaining({ nodeDir: 'a', skipInit: false })
        );
    });

    it('aborts a remote connect if another wallet is selected while stopping outgoing LDK Node', async () => {
        const { settings, view, runner, refresh, ldk } = setup(1);
        settings.ldkNodeStarted = true;
        const stopping = deferred();
        ldk.stopLdkNode.mockReturnValueOnce(stopping.promise);

        const initial = runner.run(refresh);
        await flush();
        expect(ldk.stopLdkNode).toHaveBeenCalledTimes(1);

        select(settings, 3);
        stopping.resolve();
        await initial;

        expect(ldk.stopLdkNode).toHaveBeenCalledTimes(1);
        expect(view.props.NodeInfoStore.getNodeInfo).toHaveBeenCalledTimes(1);
        expect(settings.ldkNodeStarted).toBe(false);
        expect(settings.connecting).toBe(false);
    });

    it('does not stop LDK Node twice when its restart is superseded by a remote wallet', async () => {
        const { settings, runner, refresh, ldk } = setup(0);
        settings.ldkNodeStarted = true;
        const stopping = deferred();
        ldk.stopLdkNode.mockReturnValueOnce(stopping.promise);

        const initial = runner.run(refresh);
        await flush();
        select(settings, 1);
        stopping.resolve();
        await initial;

        expect(ldk.stopLdkNode).toHaveBeenCalledTimes(1);
        expect(ldk.startLdkNodeWallet).not.toHaveBeenCalled();
        expect(settings.ldkNodeStarted).toBe(false);
    });

    it('clears ldkNodeStarted when startLdkNodeWallet fails', async () => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const { settings, runner, refresh, ldk } = setup(0);
        ldk.startLdkNodeWallet.mockRejectedValueOnce(
            Object.assign(new Error('VSS unreachable'), { code: 'vss_error' })
        );

        await runner.run(refresh);

        expect(settings.ldkNodeStarted).toBe(false);
        expect(settings.error).toBe(true);
    });

    it('exits without polling waitForLdkNodeReady or showing alerts when startLdkNodeWallet returns superseded', async () => {
        const { settings, view, runner, refresh, ldk } = setup(0);
        ldk.startLdkNodeWallet.mockResolvedValueOnce({
            superseded: true,
            esploraError: 'stale esplora error'
        });

        await runner.run(refresh);

        expect(settings.ldkNodeSyncing).toBe(false);
        expect(settings.fetchLock).toBe(false);
        expect(settings.connecting).toBe(true);
        expect(ldk.waitForLdkNodeReady).not.toHaveBeenCalled();
        expect(view.props.AlertStore.setEsploraError).not.toHaveBeenCalled();
        expect(view.props.AlertStore.setVssError).not.toHaveBeenCalled();
        expect(view.props.AlertStore.setRgsError).not.toHaveBeenCalled();
    });
});

// The loading screen shows the embedded LND phase; it must not outlive the
// connect that reported it
describe('embedded LND connect phase', () => {
    const run = async (startLnd: (args: any) => Promise<void>) => {
        const ctx = setup(2);
        ctx.settings.lndDir = 'c';
        ctx.view.props.SyncStore.startSyncing = jest.fn();
        const { ChannelBackupStore } = ctx.view.props;
        ChannelBackupStore.recoverStaticChannelBackup = jest.fn(async () => {});
        ChannelBackupStore.initSubscribeChannelEvents = jest.fn();
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const phases: any[] = [];
        const setState = ctx.view.setState;
        ctx.view.setState = (patch: any) => {
            if ('embeddedLndPhase' in patch) {
                phases.push(patch.embeddedLndPhase);
            }
            setState(patch);
        };
        ctx.lnd.startLnd.mockImplementation(startLnd);
        try {
            await ctx.runner.run(ctx.refresh);
        } catch {
            // the failed-start case rejects; only the phase matters here
        }
        await flush();
        return { ...ctx, phases };
    };

    it('clears the phase once LND is up', async () => {
        const { view, phases } = await run(async ({ onProgress }) => {
            onProgress('unlocking');
            onProgress('waitingForRpc');
        });

        expect(phases).toEqual(
            expect.arrayContaining(['unlocking', 'waitingForRpc'])
        );
        expect(view.state.embeddedLndPhase).toBeUndefined();
    });

    it('clears the phase when starting LND fails', async () => {
        const { view, phases } = await run(async ({ onProgress }) => {
            onProgress('unlocking');
            throw new Error('unable to start');
        });

        expect(phases).toContain('unlocking');
        expect(view.state.embeddedLndPhase).toBeUndefined();
    });
});

describe('embedded LND mission control reset after graph reset', () => {
    const setupEmbedded = ({
        expressGraphSyncEnabled = true,
        resetExpressGraphSyncOnStartup = true,
        resetFailed = false,
        resetCompleted = resetExpressGraphSyncOnStartup && !resetFailed
    }: {
        expressGraphSyncEnabled?: boolean;
        resetExpressGraphSyncOnStartup?: boolean;
        resetFailed?: boolean;
        resetCompleted?: boolean;
    } = {}) => {
        const ctx = setup(2);
        ctx.settings.lndDir = 'c';
        ctx.settings.embeddedLndNetwork = 'Mainnet';
        ctx.settings.settings = {
            ...ctx.settings.settings,
            initialLoad: false,
            expressGraphSync: expressGraphSyncEnabled,
            resetExpressGraphSyncOnStartup
        };
        ctx.settings.updateSettings.mockImplementation(async (patch: any) => {
            Object.assign(ctx.settings.settings, patch);
        });
        ctx.expressGraphSync.mockResolvedValue({
            resetFailed,
            resetCompleted
        });
        ctx.lnd.startLnd.mockResolvedValue(undefined);
        ctx.view.props.SyncStore.startSyncing = jest.fn();
        const { ChannelBackupStore } = ctx.view.props;
        ChannelBackupStore.recoverStaticChannelBackup = jest.fn(async () => {});
        ChannelBackupStore.initSubscribeChannelEvents = jest.fn();
        return ctx;
    };

    it('resets mission control after startLnd when EGS graph reset succeeds', async () => {
        const ctx = setupEmbedded();

        await ctx.runner.run(ctx.refresh);
        await flush();

        expect(ctx.settings.updateSettings).toHaveBeenCalledWith({
            resetExpressGraphSyncOnStartup: false
        });
        expect(ctx.lnd.resetMissionControl).toHaveBeenCalledTimes(1);
        expect(ctx.lnd.startLnd.mock.invocationCallOrder[0]).toBeLessThan(
            ctx.lnd.resetMissionControl.mock.invocationCallOrder[0]
        );
    });

    it('does not reset mission control on a normal startup without graph reset', async () => {
        const ctx = setupEmbedded({ resetExpressGraphSyncOnStartup: false });

        await ctx.runner.run(ctx.refresh);
        await flush();

        expect(ctx.lnd.resetMissionControl).not.toHaveBeenCalled();
    });

    it('does not reset mission control when the graph reset failed', async () => {
        const ctx = setupEmbedded({ resetFailed: true });

        await ctx.runner.run(ctx.refresh);
        await flush();

        expect(ctx.settings.updateSettings).not.toHaveBeenCalledWith({
            resetExpressGraphSyncOnStartup: false
        });
        expect(ctx.lnd.resetMissionControl).not.toHaveBeenCalled();
    });

    it('does not clear the startup flag or reset mission control when skipped before reset completes', async () => {
        const ctx = setupEmbedded({
            resetFailed: false,
            resetCompleted: false
        });

        await ctx.runner.run(ctx.refresh);
        await flush();

        expect(ctx.settings.updateSettings).not.toHaveBeenCalledWith({
            resetExpressGraphSyncOnStartup: false
        });
        expect(ctx.lnd.resetMissionControl).not.toHaveBeenCalled();
    });

    it('still resets mission control after a transient startLnd retry', async () => {
        jest.useFakeTimers();
        try {
            const ctx = setupEmbedded();
            ctx.expressGraphSync
                .mockResolvedValueOnce({
                    resetFailed: false,
                    resetCompleted: true
                })
                .mockResolvedValue({
                    resetFailed: false,
                    resetCompleted: false
                });
            ctx.lnd.startLnd
                .mockRejectedValueOnce(
                    new Error('RPC server is in the process of starting up')
                )
                .mockResolvedValueOnce(undefined);

            const run = ctx.runner.run(ctx.refresh);
            await jest.advanceTimersByTimeAsync(0);
            expect(ctx.settings.settings.resetExpressGraphSyncOnStartup).toBe(
                false
            );
            expect(ctx.lnd.resetMissionControl).not.toHaveBeenCalled();

            await jest.advanceTimersByTimeAsync(2000);
            await run;

            expect(ctx.lnd.startLnd).toHaveBeenCalledTimes(2);
            expect(ctx.lnd.resetMissionControl).toHaveBeenCalledTimes(1);
        } finally {
            jest.useRealTimers();
        }
    });

    it('does not leak a pending mission control reset to a different lndDir', async () => {
        jest.useFakeTimers();
        try {
            const ctx = setupEmbedded();
            ctx.expressGraphSync
                .mockResolvedValueOnce({
                    resetFailed: false,
                    resetCompleted: true
                })
                .mockResolvedValue({
                    resetFailed: false,
                    resetCompleted: false
                });
            ctx.lnd.startLnd
                .mockRejectedValueOnce(
                    new Error('RPC server is in the process of starting up')
                )
                .mockResolvedValueOnce(undefined);

            const first = ctx.runner.run(ctx.refresh);
            await jest.advanceTimersByTimeAsync(0);
            expect(ctx.lnd.resetMissionControl).not.toHaveBeenCalled();

            // Switch to a different embedded LND wallet while retry is sleeping
            ctx.settings.lndDir = 'other-wallet';
            ctx.settings.connectionSeq++;
            ctx.settings.setConnectingStatus(true);
            await ctx.runner.run(ctx.refresh);
            await jest.advanceTimersByTimeAsync(2000);
            await first;

            expect(ctx.lnd.resetMissionControl).not.toHaveBeenCalled();
        } finally {
            jest.useRealTimers();
        }
    });

    it('does not clear a newer reset flag or schedule mission control reset if superseded during expressGraphSync', async () => {
        const ctx = setupEmbedded();
        const egs = deferred<{
            resetFailed: boolean;
            resetCompleted: boolean;
        }>();
        ctx.expressGraphSync.mockReturnValueOnce(egs.promise);

        const initial = ctx.runner.run(ctx.refresh);
        await flush();
        expect(ctx.expressGraphSync).toHaveBeenCalledTimes(1);

        // Switch away while expressGraphSync() is pending and arm a new reset request
        select(ctx.settings, 1);
        ctx.settings.settings = {
            ...ctx.settings.settings,
            resetExpressGraphSyncOnStartup: true
        };

        egs.resolve({ resetFailed: false, resetCompleted: true });
        await initial;
        await flush();

        expect(ctx.settings.updateSettings).not.toHaveBeenCalledWith({
            resetExpressGraphSyncOnStartup: false
        });
        expect(ctx.settings.settings.resetExpressGraphSyncOnStartup).toBe(true);
        expect(ctx.lnd.resetMissionControl).not.toHaveBeenCalled();

        // Switching back to the original embedded LND wallet without a startup reset
        // must not inherit a stale pending mission control reset
        select(ctx.settings, 2);
        ctx.settings.settings = {
            ...ctx.settings.settings,
            resetExpressGraphSyncOnStartup: false
        };
        ctx.expressGraphSync.mockResolvedValueOnce({
            resetFailed: false,
            resetCompleted: false
        });
        await ctx.runner.run(ctx.refresh);
        await flush();

        expect(ctx.lnd.resetMissionControl).not.toHaveBeenCalled();
    });

    it('still finishes connecting if resetMissionControl rejects', async () => {
        const ctx = setupEmbedded();
        ctx.lnd.resetMissionControl.mockRejectedValueOnce(
            new Error('router not ready')
        );

        await ctx.runner.run(ctx.refresh);
        await flush();

        expect(ctx.lnd.resetMissionControl).toHaveBeenCalledTimes(1);
        expect(ctx.view.props.NodeInfoStore.getNodeInfo).toHaveBeenCalledTimes(
            1
        );
    });
});
