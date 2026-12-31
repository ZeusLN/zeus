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
jest.mock('react-native-device-info', () => ({ getTotalMemory: jest.fn() }));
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
jest.mock('../lndmobile/LndMobileInjection', () => ({}));
jest.mock('../stores/Stores', () => {
    const { observable, when } = jest.requireActual('mobx');
    // the graph sync part of SyncStore
    const syncStore = observable({
        isInExpressGraphSync: false,
        setExpressGraphSyncStatus(syncing: boolean) {
            syncStore.isInExpressGraphSync = syncing;
        },
        waitForExpressGraphSyncEnd: () =>
            when(() => !syncStore.isInExpressGraphSync)
    });
    return {
        settingsStore: { settings: {}, lndDir: 'lnd' },
        syncStore
    };
});
jest.mock('../stores/SettingsStore', () => ({
    DEFAULT_SPEEDLOADER: 'https://example.com/graph'
}));
jest.mock('./LocaleUtils', () => ({ localeString: (key: string) => key }));
jest.mock('./ChannelMigrationUtils', () => ({ importChannelDb: jest.fn() }));

import { NativeModules } from 'react-native';
import { cancelGossipSync, gossipSync } from '../lndmobile/index';
import { settingsStore, syncStore } from '../stores/Stores';
import { expressGraphSync } from './LndMobileUtils';

// LND marks a graph download as done before it starts (the "lastrun" file)
// and skips every sync in the 24 hours after it
describe('expressGraphSync and the mark of the last download', () => {
    const originalLndMobileTools = NativeModules.LndMobileTools;
    const deleteMark = jest.fn();
    const deleteDownloadedGraph = jest.fn();
    const mockGossipSync = gossipSync as jest.Mock;

    beforeEach(() => {
        jest.clearAllMocks();
        jest.spyOn(console, 'log').mockImplementation();
        deleteMark.mockReset().mockResolvedValue(true);
        deleteDownloadedGraph.mockReset().mockResolvedValue(null);
        mockGossipSync.mockReset();
        NativeModules.LndMobileTools = {
            DEBUG_deleteSpeedloaderLastrunFile: deleteMark,
            DEBUG_deleteSpeedloaderDgraphDirectory: deleteDownloadedGraph
        } as any;
        settingsStore.settings.resetExpressGraphSyncOnStartup = false;
    });

    afterEach(() => {
        jest.restoreAllMocks();
        NativeModules.LndMobileTools = originalLndMobileTools;
    });

    it.each([
        'go.Universe$proxyerror: unexpected EOF',
        'dial tcp 127.0.0.1:443: connect: connection refused'
    ])('deletes the mark when the download fails: %s', async (message) => {
        mockGossipSync.mockRejectedValue(new Error(message));

        await expect(expressGraphSync()).resolves.toEqual({
            resetFailed: false
        });

        expect(deleteMark).toHaveBeenCalledTimes(1);
        expect(syncStore.isInExpressGraphSync).toBe(false);
    });

    it('deletes the mark when the download is skipped', async () => {
        let fail!: (error: Error) => void;
        mockGossipSync.mockReturnValue(
            new Promise((_, reject) => (fail = reject))
        );
        const sync = expressGraphSync();

        // the Skip button
        syncStore.setExpressGraphSyncStatus(false);
        await sync;
        expect(cancelGossipSync).toHaveBeenCalledTimes(1);
        fail(new Error('go.Universe$proxyerror: context canceled'));
        await new Promise((resolve) => setImmediate(resolve));

        expect(deleteMark).toHaveBeenCalledTimes(1);
    });

    // LND keeps the cancel until the process ends and does not look at the
    // mark then, so the mark can belong to a download that was fine
    it('keeps the mark when lnd refuses the sync after an earlier cancel', async () => {
        mockGossipSync.mockRejectedValue(
            new Error('go.Universe$proxyerror: context canceled')
        );

        await expressGraphSync();

        expect(deleteMark).not.toHaveBeenCalled();
        expect(syncStore.isInExpressGraphSync).toBe(false);
    });

    it.each(['dl=true,done_commit_err=<nil>', 'skip_time_constraint'])(
        'keeps the mark when the sync ends with %s',
        async (response) => {
            mockGossipSync.mockResolvedValue(`response=${response}`);

            await expressGraphSync();

            expect(deleteMark).not.toHaveBeenCalled();
        }
    );

    // iOS rejects when there is no file
    it('goes on with the start when there is no mark to delete', async () => {
        mockGossipSync.mockRejectedValue(new Error('unexpected EOF'));
        deleteMark.mockRejectedValue(new Error('no such file'));

        await expect(expressGraphSync()).resolves.toEqual({
            resetFailed: false
        });
    });

    it('deletes the downloaded graph on a reset when there is no mark', async () => {
        settingsStore.settings.resetExpressGraphSyncOnStartup = true;
        deleteMark.mockRejectedValue(new Error('no such file'));
        mockGossipSync.mockResolvedValue('response=dl=true');

        await expressGraphSync();

        expect(deleteDownloadedGraph).toHaveBeenCalledTimes(1);
        expect(gossipSync).toHaveBeenCalledTimes(1);
    });
});
