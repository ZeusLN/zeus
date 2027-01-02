// Regression coverage for the duress / failed-attempts wipe gap (KEY-005):
// clearAllData() must stop and delete the on-disk LND/LDK node data
// directories, not only the keychain/Cashu/settings entries. Lockscreen's
// duress (`deleteNodes`) and lockout (`authenticationFailure`) handlers both
// route through clearAllData(), so this guards that the seed-bearing node
// directories are actually removed by a wipe.

jest.mock('react-native-keychain', () => ({
    resetInternetCredentials: jest.fn().mockResolvedValue(true)
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
    clear: jest.fn().mockResolvedValue(undefined),
    setItem: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('react-native-encrypted-storage', () => ({
    getItem: jest.fn().mockResolvedValue(null),
    setItem: jest.fn().mockResolvedValue(undefined),
    removeItem: jest.fn().mockResolvedValue(undefined),
    clear: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('react-native-blob-util', () => ({
    fs: {
        dirs: { LibraryDir: '/lib', DocumentDir: '/docs' },
        exists: jest.fn().mockResolvedValue(false),
        unlink: jest.fn().mockResolvedValue(undefined),
        ls: jest.fn().mockResolvedValue([])
    }
}));
jest.mock('react-native-notifications', () => ({
    Notifications: { removeAllDeliveredNotifications: jest.fn() }
}));

jest.mock('../storage', () => ({
    getItem: jest.fn().mockResolvedValue(null),
    removeItem: jest.fn().mockResolvedValue(true),
    setItem: jest.fn().mockResolvedValue(true),
    blockWrites: jest.fn(),
    getInternetPasswordServers: jest.fn().mockResolvedValue([]),
    KEY_PREFIX: 'zeus:',
    getRawItem: jest.fn().mockResolvedValue(null),
    removeRawItem: jest.fn().mockResolvedValue(undefined)
}));

// Native CDK bridge. Both wipe paths must drop the SQLite handles before
// unlinking, so isAvailable() defaults to true here: with the real (absent)
// native module it returns false and the dispose branches would never run in
// this suite.
jest.mock('../cashu-cdk', () => ({
    __esModule: true,
    default: {
        isAvailable: jest.fn().mockReturnValue(true),
        getDatabasePath: jest.fn().mockResolvedValue(''),
        deleteWalletDatabase: jest.fn().mockResolvedValue(true),
        closeWalletDatabase: jest.fn().mockResolvedValue(true)
    }
}));

// The functions under regression - assert clearAllData delegates to them.
jest.mock('./LndMobileUtils', () => ({
    deleteLndWallet: jest.fn().mockResolvedValue(true)
}));
jest.mock('./LdkNodeUtils', () => ({
    deleteLdkNodeWallet: jest.fn().mockResolvedValue(undefined),
    getLdkNodeBaseDirectory: jest.fn().mockReturnValue('/docs/ldk-node'),
    stopLdkNode: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('./ChannelMigrationUtils', () => ({
    purgeChannelDbStagingFiles: jest.fn().mockResolvedValue(undefined)
}));

// Retry backoff - keep the suite from actually waiting on it
jest.mock('./SleepUtils', () => ({
    sleep: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('./TorUtils', () => ({
    clearTorData: jest.fn().mockResolvedValue(undefined)
}));

// The real derivation runs scrypt (N=32768); its correctness is pinned by
// AezeedUtils.test.ts against lnd-generated golden vectors. Here only the
// wiring matters: the derived pubkey must be turned into a cleared key.
jest.mock('./AezeedUtils', () => ({
    deriveEmbeddedNodeId: jest
        .fn()
        .mockResolvedValue(
            '020b4e17f82873d40c1abff7a9140b6a56c04a845e1abe6ab71ef3269836d47abd'
        )
}));

// Store modules are imported only for their storage-key constants; mock them
// so the real (native-dependency-heavy) store modules are never loaded.
jest.mock('../stores/SettingsStore', () => ({
    STORAGE_KEY: 'zeus-settings-v2',
    CURRENCY_CODES_KEY: 'zeus-currency-codes',
    LEGACY_CURRENCY_CODES_KEY: 'currency-codes',
    FAVORITE_CURRENCIES_KEY: 'favorite-currencies'
}));
jest.mock('../stores/NotesStore', () => ({
    NOTES_KEY: 'notes-keys',
    LEGACY_NOTES_KEY: 'noteKeys'
}));
jest.mock('../stores/ContactStore', () => ({
    CONTACTS_KEY: 'zeus-contacts',
    LEGACY_CONTACTS_KEY: 'contacts'
}));
jest.mock('../stores/ChannelBackupStore', () => ({
    LAST_CHANNEL_BACKUP_STATUS: 'last-channel-backup-status',
    LAST_CHANNEL_BACKUP_TIME: 'last-channel-backup-time',
    LEGACY_LAST_CHANNEL_BACKUP_STATUS: 'lastChannelBackupStatus',
    LEGACY_LAST_CHANNEL_BACKUP_TIME: 'lastChannelBackupTime'
}));
jest.mock('../stores/LightningAddressStore', () => ({
    ADDRESS_ACTIVATED_STRING: 'address-activated',
    HASHES_STORAGE_STRING: 'hashes',
    LEGACY_ADDRESS_ACTIVATED_STRING: 'addressActivated',
    LEGACY_HASHES_STORAGE_STRING: 'hashesStorage'
}));
jest.mock('../stores/PosStore', () => ({
    POS_HIDDEN_KEY: 'pos-hidden',
    POS_STANDALONE_KEY: 'pos-standalone',
    LEGACY_POS_HIDDEN_KEY: 'posHidden',
    LEGACY_POS_STANDALONE_KEY: 'posStandalone'
}));
jest.mock('../stores/InventoryStore', () => ({
    CATEGORY_KEY: 'category',
    PRODUCT_KEY: 'product',
    LEGACY_CATEGORY_KEY: 'categoryLegacy',
    LEGACY_PRODUCT_KEY: 'productLegacy'
}));
jest.mock('../stores/UnitsStore', () => ({
    UNIT_KEY: 'unit',
    LEGACY_UNIT_KEY: 'unitLegacy'
}));
jest.mock('../stores/UTXOsStore', () => ({
    HIDDEN_ACCOUNTS_KEY: 'hidden-accounts',
    LEGACY_HIDDEN_ACCOUNTS_KEY: 'hiddenAccounts'
}));
jest.mock('../stores/LSPStore', () => ({
    LSPS_ORDERS_KEY: 'lsps-orders',
    LEGACY_LSPS1_ORDERS_KEY: 'lsps1Orders'
}));
jest.mock('../stores/ActivityStore', () => ({
    ACTIVITY_FILTERS_KEY: 'activity-filters',
    LEGACY_ACTIVITY_FILTERS_KEY: 'activityFilters'
}));
jest.mock('../utils/MigrationUtils', () => ({
    __esModule: true,
    IS_BACKED_UP_KEY: 'is-backed-up',
    default: { clearConfirmedFlags: jest.fn() }
}));
jest.mock('../utils/SwapUtils', () => ({
    SWAPS_KEY: 'swaps',
    REVERSE_SWAPS_KEY: 'reverse-swaps',
    SWAPS_RESCUE_KEY: 'swaps-rescue-key',
    SWAPS_LAST_USED_KEY: 'swaps-last-used-key',
    RESCUE_KEY_REPLACED_KEY: 'swaps-rescue-key-replaced',
    // the real comparison is covered in SwapUtils.test.ts
    isWalletSeed: (mnemonic: any, nodes: any[]) =>
        !!mnemonic && nodes.some((node) => node.ldkMnemonic === mnemonic),
    purgeLegacyRescueKeyFiles: jest.fn().mockResolvedValue(undefined),
    unlinkRescueKeyStagingFile: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('../utils/NodeConfigStagingUtils', () => ({
    purgeNodeConfigStagingFiles: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('../utils/ChannelExportStagingUtils', () => ({
    CHANNEL_DB_EXPORT_REGEX: jest.requireActual(
        '../utils/ChannelExportStagingUtils'
    ).CHANNEL_DB_EXPORT_REGEX,
    purgeChannelExportStaging: jest.fn().mockResolvedValue(undefined),
    purgeLegacyChannelExports: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('../stores/NostrWalletConnectStore', () => ({
    NWC_CONNECTIONS_KEY: 'zeus-nwc-connections',
    NWC_CLIENT_KEYS: 'zeus-nwc-client-keys',
    NWC_SERVICE_KEYS: 'zeus-nwc-service-keys',
    NWC_PROCESSED_EVENTS_KEY: 'zeus-nwc-processed-events',
    NWC_CASHU_ENABLED: 'zeus-nwc-cashu-enabled',
    NWC_LUD16_ENABLED: 'zeus-nwc-lud16-enabled',
    NWC_PERSISTENT_SERVICE_ENABLED: 'persistentNWCServicesEnabled'
}));
jest.mock('../utils/SpliceUtils', () => ({
    SPLICES_KEY: 'zeus-splices'
}));
jest.mock('../utils/RatingUtils', () => ({
    PAYMENT_COUNT_KEY: 'successfulPaymentCount',
    RATING_DISMISSED_KEY: 'ratingDismissedPermanently'
}));
jest.mock('./ActivityCsvUtils', () => ({
    purgeLegacyActivityCsvExports: jest.fn().mockResolvedValue(undefined),
    purgeCsvShareStaging: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('./NodeConfigUtils', () => ({
    purgeLegacyNodeConfigExports: jest.fn().mockResolvedValue(undefined)
}));

import { createHash } from 'node:crypto';
// @ts-ignore: Networking is exported at runtime but missing from the legacy typings
import { BackHandler, NativeModules, Networking, Platform } from 'react-native';
import EncryptedStorage from 'react-native-encrypted-storage';
import * as Keychain from 'react-native-keychain';
import { Notifications } from 'react-native-notifications';
import ReactNativeBlobUtil from 'react-native-blob-util';
import RNFS from 'react-native-fs';

import fs from 'fs';
import path from 'path';

import CashuDevKit from '../cashu-cdk';
import Storage from '../storage';
import { deriveEmbeddedNodeId } from './AezeedUtils';
import { purgeChannelDbStagingFiles } from './ChannelMigrationUtils';
import {
    blockNavigationDuringWipe,
    clearAllData,
    clearNfcTagData,
    clearNodeKeychainData,
    clearCDKDatabase,
    clearCDKDatabaseForNode,
    deleteNodeDataDirectoryWithRetry,
    CASHU_KEY_SUFFIXES
} from './DataClearUtils';
import { deleteLndWallet } from './LndMobileUtils';
import { deleteLdkNodeWallet, stopLdkNode } from './LdkNodeUtils';
import { purgeNodeConfigStagingFiles } from './NodeConfigStagingUtils';
import {
    purgeLegacyActivityCsvExports,
    purgeCsvShareStaging
} from './ActivityCsvUtils';
import { purgeLegacyNodeConfigExports } from './NodeConfigUtils';
import { sleep } from './SleepUtils';
import MigrationUtils from './MigrationUtils';
import LncCredentialStore, {
    rememberCredentials
} from '../backends/LNC/credentialStore';

const mockedDeleteLndWallet = deleteLndWallet as jest.Mock;
const mockedDeleteLdkNodeWallet = deleteLdkNodeWallet as jest.Mock;
const mockedStopLdkNode = stopLdkNode as jest.Mock;
const mockedStorageGetItem = Storage.getItem as jest.Mock;
const mockedSleep = sleep as jest.Mock;
const mockedStorageRemoveItem = Storage.removeItem as jest.Mock;
const mockedPurgeCsvExports = purgeLegacyActivityCsvExports as jest.Mock;
const mockedPurgeCsvStaging = purgeCsvShareStaging as jest.Mock;
const mockedPurgeConfigExports = purgeLegacyNodeConfigExports as jest.Mock;

// Node's crypto, so the expected keys do not depend on the app's hashing library
const lncHash = (value: string) =>
    createHash('sha256').update(value, 'utf8').digest('hex');

// clearKey() clears each key via Storage.removeItem(rawKey); asserting on it is
// the cleanest way to prove a namespaced key was targeted by a wipe.
const removedKeys = () =>
    mockedStorageRemoveItem.mock.calls.map((call) => call[0]);

// Keep test output clean
jest.spyOn(console, 'log').mockImplementation(() => {});
jest.spyOn(console, 'warn').mockImplementation(() => {});

// Platform.OS overrides restore through a tracked handle rather than
// jest.restoreAllMocks(): restoreAllMocks would also tear down the console
// spies above for every subsequent test, and an in-test restore leaks the
// replacement when an assertion throws before reaching it.
let replacedPlatformOS: { restore: () => void } | undefined;
const setPlatformOS = (os: typeof Platform.OS) => {
    replacedPlatformOS = jest.replaceProperty(Platform, 'OS', os);
};
afterEach(() => {
    replacedPlatformOS?.restore();
    replacedPlatformOS = undefined;
});

const settingsWithNodes = (nodes: any[]) => ({
    getItem: (key: string) =>
        key === 'zeus-settings-v2'
            ? Promise.resolve(JSON.stringify({ nodes }))
            : Promise.resolve(null)
});

// The export/import flows stage a plaintext copy of every node config, seed
// phrases included, in app cache. A kill between staging it and the unlink in
// their finally blocks leaves the plaintext behind, and the wipe used to walk
// straight past it: it purged the analogous rescue-key staging but had no step
// for node-config staging, so a duress wipe reported success while seed
// material stayed on disk.
describe('clearAllData node-config staging purge', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockedStorageGetItem.mockResolvedValue(null);
    });

    it('purges node-config staging files once for a multi-node wallet', async () => {
        mockedStorageGetItem.mockImplementation(
            settingsWithNodes([
                { implementation: 'embedded-lnd', lndDir: 'lnd-1' },
                { implementation: 'ldk-node', ldkNodeDir: 'ldk-2' }
            ]).getItem
        );

        await clearAllData();

        expect(purgeNodeConfigStagingFiles).toHaveBeenCalledTimes(1);
    });

    it('purges them even when there are no configured nodes', async () => {
        await clearAllData();

        expect(purgeNodeConfigStagingFiles).toHaveBeenCalledTimes(1);
    });

    // The steps that follow take seconds on a device (a seed-derived node id
    // per embedded wallet on iOS, then up to three 500ms retries per node
    // shutdown). The sweep needs none of their results, so it runs first: a
    // force-stop during them must not be what leaves the plaintext behind.
    it('purges before the slow node teardown, not after it', async () => {
        mockedStorageGetItem.mockResolvedValue(
            JSON.stringify({
                nodes: [{ implementation: 'embedded-lnd', seedPhrase: [] }]
            })
        );

        await clearAllData();

        expect(
            (purgeNodeConfigStagingFiles as jest.Mock).mock
                .invocationCallOrder[0]
        ).toBeLessThan(mockedStorageGetItem.mock.invocationCallOrder[0]);
    });
});

describe('clearAllData export artifact sweep', () => {
    const {
        purgeChannelExportStaging,
        purgeLegacyChannelExports
    } = require('../utils/ChannelExportStagingUtils');

    beforeEach(() => {
        jest.clearAllMocks();
        mockedStorageGetItem.mockResolvedValue(null);
    });

    // A channel backup names every peer and balance, so a panic/duress wipe
    // must not leave one staged in cache or sitting in iOS Documents from an
    // older build
    it('sweeps staged and legacy channel backups', async () => {
        await clearAllData();

        expect(purgeChannelExportStaging).toHaveBeenCalled();
        expect(purgeLegacyChannelExports).toHaveBeenCalled();
    });
});

describe('clearAllData node data directory wipe (KEY-005 regression)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockedStorageGetItem.mockResolvedValue(null);
        mockedDeleteLndWallet.mockResolvedValue(true);
        mockedDeleteLdkNodeWallet.mockResolvedValue(undefined);
    });

    it('stops and deletes the data directory for an embedded-lnd node', async () => {
        mockedStorageGetItem.mockImplementation(
            settingsWithNodes([
                { implementation: 'embedded-lnd', lndDir: 'lnd-abc' }
            ]).getItem
        );

        await clearAllData();

        expect(mockedDeleteLndWallet).toHaveBeenCalledWith('lnd-abc');
    });

    it('defaults the embedded-lnd directory to "lnd" when lndDir is absent', async () => {
        mockedStorageGetItem.mockImplementation(
            settingsWithNodes([{ implementation: 'embedded-lnd' }]).getItem
        );

        await clearAllData();

        expect(mockedDeleteLndWallet).toHaveBeenCalledWith('lnd');
    });

    it('stops the LDK node before deleting its data directory', async () => {
        mockedStorageGetItem.mockImplementation(
            settingsWithNodes([
                { implementation: 'ldk-node', ldkNodeDir: 'ldk-node-xyz' }
            ]).getItem
        );

        await clearAllData();

        expect(mockedStopLdkNode).toHaveBeenCalled();
        expect(mockedDeleteLdkNodeWallet).toHaveBeenCalledWith('ldk-node-xyz');
        // stop must be ordered before the unlink
        expect(mockedStopLdkNode.mock.invocationCallOrder[0]).toBeLessThan(
            mockedDeleteLdkNodeWallet.mock.invocationCallOrder[0]
        );
    });

    it('wipes every configured node directory in a multi-node wallet', async () => {
        mockedStorageGetItem.mockImplementation(
            settingsWithNodes([
                { implementation: 'embedded-lnd', lndDir: 'lnd-1' },
                { implementation: 'ldk-node', ldkNodeDir: 'ldk-2' }
            ]).getItem
        );

        await clearAllData();

        expect(mockedDeleteLndWallet).toHaveBeenCalledWith('lnd-1');
        expect(mockedDeleteLdkNodeWallet).toHaveBeenCalledWith('ldk-2');
    });

    it('purges legacy export artifacts from shared storage', async () => {
        await clearAllData();

        expect(mockedPurgeCsvExports).toHaveBeenCalledTimes(1);
        expect(mockedPurgeCsvStaging).toHaveBeenCalledTimes(1);
        expect(mockedPurgeConfigExports).toHaveBeenCalledTimes(1);
    });

    it('does not delete an ldk-node directory when ldkNodeDir is missing', async () => {
        mockedStorageGetItem.mockImplementation(
            settingsWithNodes([{ implementation: 'ldk-node' }]).getItem
        );

        await clearAllData();

        expect(mockedDeleteLdkNodeWallet).not.toHaveBeenCalled();
    });

    it('is a no-op for node deletion when there are no configured nodes', async () => {
        mockedStorageGetItem.mockImplementation(settingsWithNodes([]).getItem);

        await clearAllData();

        expect(mockedDeleteLndWallet).not.toHaveBeenCalled();
        expect(mockedDeleteLdkNodeWallet).not.toHaveBeenCalled();
        expect(mockedStopLdkNode).not.toHaveBeenCalled();
    });

    it('tolerates a missing / unreadable settings blob without throwing', async () => {
        mockedStorageGetItem.mockResolvedValue(null);

        await expect(clearAllData()).resolves.toBeUndefined();

        expect(mockedDeleteLndWallet).not.toHaveBeenCalled();
        expect(mockedDeleteLdkNodeWallet).not.toHaveBeenCalled();
    });
});

describe('clearAllData Tor data', () => {
    const { clearTorData } = require('./TorUtils');
    const mockedClearTorData = clearTorData as jest.Mock;
    const mockedAsyncStorageClear =
        require('@react-native-async-storage/async-storage').clear as jest.Mock;

    beforeEach(() => {
        jest.clearAllMocks();
        mockedStorageGetItem.mockResolvedValue(null);
        mockedClearTorData.mockResolvedValue(undefined);
    });

    it('stops Tor and deletes its data directories', async () => {
        await clearAllData();

        expect(mockedClearTorData).toHaveBeenCalledTimes(1);
    });

    it('finishes the wipe when clearing Tor data fails', async () => {
        mockedClearTorData.mockRejectedValueOnce(new Error('unlink failed'));

        await expect(clearAllData()).resolves.toBeUndefined();

        expect(mockedAsyncStorageClear).toHaveBeenCalled();
        expect(EncryptedStorage.clear).toHaveBeenCalled();
    });

    // Every second before the settings blob is gone is one in which a
    // force-stop leaves every seed on the device
    it('deletes the seeds without waiting for Tor to stop', async () => {
        const { Tor } = require('react-native-nitro-tor');
        const TorUtils = jest.requireActual('./TorUtils');
        // Tor was started by this JS context and its shutdown hangs
        Tor.http.request.mockResolvedValueOnce({ statusCode: 200 });
        await TorUtils.doTorRequest(
            'http://example.onion',
            TorUtils.RequestMethod.GET
        );
        Tor.daemon.stop.mockReturnValueOnce(new Promise(() => {}));
        mockedClearTorData.mockImplementationOnce(TorUtils.clearTorData);

        jest.useFakeTimers();
        try {
            let finished = false;
            const wipe = clearAllData().then(() => {
                finished = true;
            });
            await jest.advanceTimersByTimeAsync(
                TorUtils.TOR_STOP_TIMEOUT_MS - 1
            );

            expect(Tor.daemon.stop).toHaveBeenCalledTimes(1);
            expect(removedKeys()).toContain('zeus-settings-v2');
            // still recorded, so a launch after a kill here deletes Tor's data
            expect(finished).toBe(false);
            expect(EncryptedStorage.removeItem).not.toHaveBeenCalledWith(
                'wipe-pending'
            );

            await jest.advanceTimersByTimeAsync(1);
            await wipe;
            expect(EncryptedStorage.removeItem).toHaveBeenCalledWith(
                'wipe-pending'
            );
        } finally {
            jest.useRealTimers();
        }
    });
});

// The wipe runs on the duress path, so a failed directory deletion must be
// retried rather than surfaced: halting would leave the keychain and settings
// blob unwiped, and an error in the UI would disclose the duress mechanism.
describe('clearAllData node data directory retry', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockedStorageGetItem.mockResolvedValue(null);
        mockedDeleteLndWallet.mockResolvedValue(true);
        mockedDeleteLdkNodeWallet.mockResolvedValue(undefined);
    });

    it('retries an embedded-lnd deletion that reports failure', async () => {
        mockedStorageGetItem.mockImplementation(
            settingsWithNodes([
                { implementation: 'embedded-lnd', lndDir: 'lnd-abc' }
            ]).getItem
        );
        mockedDeleteLndWallet
            .mockResolvedValueOnce(false)
            .mockResolvedValueOnce(true);

        await clearAllData();

        expect(mockedDeleteLndWallet).toHaveBeenCalledTimes(2);
        expect(mockedSleep).toHaveBeenCalledTimes(1);
    });

    it('retries an LDK deletion that throws', async () => {
        mockedStorageGetItem.mockImplementation(
            settingsWithNodes([
                { implementation: 'ldk-node', ldkNodeDir: 'ldk-xyz' }
            ]).getItem
        );
        mockedDeleteLdkNodeWallet
            .mockRejectedValueOnce(new Error('EBUSY'))
            .mockResolvedValueOnce(undefined);

        await clearAllData();

        expect(mockedDeleteLdkNodeWallet).toHaveBeenCalledTimes(2);
    });

    it('does not retry a deletion that succeeded first time', async () => {
        mockedStorageGetItem.mockImplementation(
            settingsWithNodes([
                { implementation: 'embedded-lnd', lndDir: 'lnd-abc' }
            ]).getItem
        );

        await clearAllData();

        expect(mockedDeleteLndWallet).toHaveBeenCalledTimes(1);
        expect(mockedSleep).not.toHaveBeenCalled();
    });

    it('gives up after 3 attempts and still completes the wipe', async () => {
        mockedStorageGetItem.mockImplementation(
            settingsWithNodes([
                { implementation: 'embedded-lnd', lndDir: 'lnd-abc' }
            ]).getItem
        );
        mockedDeleteLndWallet.mockResolvedValue(false);

        // never rejects - the caller must be free to restart
        await expect(clearAllData()).resolves.toBeUndefined();

        expect(mockedDeleteLndWallet).toHaveBeenCalledTimes(3);
    });

    it('still wipes later nodes after an earlier node exhausts its retries', async () => {
        mockedStorageGetItem.mockImplementation(
            settingsWithNodes([
                { implementation: 'embedded-lnd', lndDir: 'lnd-1' },
                { implementation: 'ldk-node', ldkNodeDir: 'ldk-2' }
            ]).getItem
        );
        mockedDeleteLndWallet.mockResolvedValue(false);

        await clearAllData();

        expect(mockedDeleteLndWallet).toHaveBeenCalledTimes(3);
        expect(mockedDeleteLdkNodeWallet).toHaveBeenCalledWith('ldk-2');
    });
});

// Node directories can outlive their config: a single-wallet deletion
// removes the config before the directory, and the user can skip a failed
// directory removal. The wipe must find these on disk.
describe('clearAllData orphaned node data directories', () => {
    const mockedLs = ReactNativeBlobUtil.fs.ls as jest.Mock;
    const mockedExists = ReactNativeBlobUtil.fs.exists as jest.Mock;

    const ORPHAN_LND = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
    const ORPHAN_LND_2 = '9b2d5a1c-7e3f-4c6a-8d1b-2f4e6a8c0d12';
    const CONFIGURED_LND = '1c4f9e2a-6b8d-4a3e-9f7c-5d2b8e1a4c63';
    const IOS_BASE = '/lib/Application Support';
    const ANDROID_BASE = '/docs/../files';

    // Simulated disk: the listing of each directory and every existing path
    const setDisk = (listings: Record<string, string[]>, paths: string[]) => {
        mockedLs.mockImplementation((dir: string) =>
            Promise.resolve(listings[dir] ?? [])
        );
        mockedExists.mockImplementation((p: string) =>
            Promise.resolve(paths.includes(p) || p in listings)
        );
    };
    const deletedLndDirs = () =>
        mockedDeleteLndWallet.mock.calls.map((call) => call[0]);
    const deletedLdkDirs = () =>
        mockedDeleteLdkNodeWallet.mock.calls.map((call) => call[0]);

    beforeEach(() => {
        jest.clearAllMocks();
        mockedStorageGetItem.mockResolvedValue(null);
        mockedDeleteLndWallet.mockResolvedValue(true);
        mockedDeleteLdkNodeWallet.mockResolvedValue(undefined);
        setDisk({}, []);
    });

    afterAll(() => {
        mockedLs.mockResolvedValue([]);
        mockedExists.mockResolvedValue(false);
    });

    it('deletes an LND directory of a wallet no longer in settings (iOS)', async () => {
        mockedStorageGetItem.mockImplementation(
            settingsWithNodes([
                { implementation: 'embedded-lnd', lndDir: CONFIGURED_LND }
            ]).getItem
        );
        setDisk({ [IOS_BASE]: [CONFIGURED_LND, ORPHAN_LND] }, [
            `${IOS_BASE}/${CONFIGURED_LND}/lnd.conf`,
            `${IOS_BASE}/${ORPHAN_LND}/lnd.conf`,
            `${IOS_BASE}/${ORPHAN_LND}/data/chain`
        ]);

        await clearAllData();

        // configured directory once (settings pass), orphan once (sweep)
        expect(deletedLndDirs()).toEqual([CONFIGURED_LND, ORPHAN_LND]);
    });

    it('deletes orphaned LND directories when the settings blob is unreadable', async () => {
        mockedStorageGetItem.mockResolvedValue(null);
        setDisk({ [IOS_BASE]: [ORPHAN_LND, ORPHAN_LND_2, 'lnd'] }, [
            `${IOS_BASE}/${ORPHAN_LND}/data/chain`,
            `${IOS_BASE}/${ORPHAN_LND_2}/logs/bitcoin`,
            `${IOS_BASE}/lnd/tls.cert`
        ]);

        await clearAllData();

        expect(deletedLndDirs().sort()).toEqual(
            [ORPHAN_LND, ORPHAN_LND_2, 'lnd'].sort()
        );
    });

    it('deletes a legacy Android LND wallet in the files dir root', async () => {
        setPlatformOS('android');
        setDisk({ [ANDROID_BASE]: ['data', 'logs', 'lnd.conf'] }, [
            `${ANDROID_BASE}/lnd.conf`,
            `${ANDROID_BASE}/data/chain`
        ]);

        await clearAllData();

        expect(deletedLndDirs()).toEqual(['lnd']);
    });

    it('does not delete the files dir root again when the legacy wallet is configured', async () => {
        setPlatformOS('android');
        mockedStorageGetItem.mockImplementation(
            settingsWithNodes([{ implementation: 'embedded-lnd' }]).getItem
        );
        setDisk({ [ANDROID_BASE]: ['data', 'lnd.conf'] }, [
            `${ANDROID_BASE}/lnd.conf`
        ]);

        await clearAllData();

        expect(deletedLndDirs()).toEqual(['lnd']);
    });

    it('leaves directories that are not ZEUS LND wallet directories alone', async () => {
        setDisk(
            {
                [IOS_BASE]: [
                    'cashu_wallet_0123456789abcdef.db',
                    'ldk-node',
                    'lnd-backup',
                    'some-library',
                    ORPHAN_LND
                ]
            },
            [
                // LND-like contents under names ZEUS never gives a wallet
                `${IOS_BASE}/lnd-backup/lnd.conf`,
                `${IOS_BASE}/some-library/logs/bitcoin`,
                // a wallet-shaped name without LND files
                `${IOS_BASE}/${ORPHAN_LND}/notes.txt`
            ]
        );

        await clearAllData();

        expect(mockedDeleteLndWallet).not.toHaveBeenCalled();
    });

    it('does not treat a stray data or logs dir in the Android files root as a wallet', async () => {
        setPlatformOS('android');
        setDisk({ [ANDROID_BASE]: ['data', 'logs'] }, [
            `${ANDROID_BASE}/data`,
            `${ANDROID_BASE}/logs`
        ]);

        await clearAllData();

        expect(mockedDeleteLndWallet).not.toHaveBeenCalled();
    });

    it('does not retry a configured LND directory that already failed', async () => {
        mockedStorageGetItem.mockImplementation(
            settingsWithNodes([
                { implementation: 'embedded-lnd', lndDir: CONFIGURED_LND }
            ]).getItem
        );
        setDisk({ [IOS_BASE]: [CONFIGURED_LND] }, [
            `${IOS_BASE}/${CONFIGURED_LND}/lnd.conf`
        ]);
        mockedDeleteLndWallet.mockResolvedValue(false);

        await clearAllData();

        expect(mockedDeleteLndWallet).toHaveBeenCalledTimes(3);
    });

    it('stops LDK Node and deletes LDK Node directories no longer in settings', async () => {
        mockedStorageGetItem.mockImplementation(
            settingsWithNodes([
                { implementation: 'ldk-node', ldkNodeDir: 'ldk-configured' }
            ]).getItem
        );
        setDisk({ '/docs/ldk-node': ['ldk-configured', 'ldk-orphan'] }, []);

        await clearAllData();

        expect(deletedLdkDirs()).toEqual(['ldk-configured', 'ldk-orphan']);
        const orphanCall = deletedLdkDirs().indexOf('ldk-orphan');
        expect(
            mockedStopLdkNode.mock.invocationCallOrder[orphanCall]
        ).toBeLessThan(
            mockedDeleteLdkNodeWallet.mock.invocationCallOrder[orphanCall]
        );
    });

    it('does not stop LDK Node when no LDK Node directory exists', async () => {
        setDisk({ [IOS_BASE]: [] }, []);

        await clearAllData();

        expect(mockedStopLdkNode).not.toHaveBeenCalled();
        expect(mockedDeleteLdkNodeWallet).not.toHaveBeenCalled();
    });

    it('still finishes the wipe when listing a directory fails', async () => {
        mockedLs.mockRejectedValue(new Error('EACCES'));
        mockedExists.mockResolvedValue(true);

        await expect(clearAllData()).resolves.toBeUndefined();
    });
});

describe('clearAllData channel database exports in Downloads', () => {
    const mockedReadDir = RNFS.readDir as jest.Mock;
    const mockedUnlink = RNFS.unlink as jest.Mock;

    const file = (name: string, isFile = true) => ({
        name,
        path: `/public-downloads/${name}`,
        isFile: () => isFile
    });
    const unlinked = () => mockedUnlink.mock.calls.map((call) => call[0]);

    beforeEach(() => {
        jest.clearAllMocks();
        mockedStorageGetItem.mockResolvedValue(null);
        mockedUnlink.mockResolvedValue(undefined);
        mockedReadDir.mockResolvedValue([
            file('zeus-lnd-mainnet-1791995129313.zip'),
            file('zeus-lnd-testnet-1791995129314.zip'),
            file('rescue_key.json'),
            file('holiday-photos.zip'),
            file('my-zeus-lnd-mainnet-1791995129313.zip'),
            file('zeus-lnd-mainnet-1791995129313 (1).zip'),
            file('zeus-lnd-regtest-1791995129313.zip'),
            file('zeus-lnd-mainnet-1791995129315.zip', false)
        ]);
    });

    afterAll(() => {
        mockedReadDir.mockResolvedValue([]);
    });

    it('deletes the exports ZEUS saved to Downloads on Android', async () => {
        setPlatformOS('android');

        await clearAllData();

        expect(mockedReadDir).toHaveBeenCalledWith('/public-downloads');
        expect(unlinked().sort()).toEqual([
            '/public-downloads/zeus-lnd-mainnet-1791995129313.zip',
            '/public-downloads/zeus-lnd-testnet-1791995129314.zip'
        ]);
    });

    it('keeps going after a failed unlink', async () => {
        setPlatformOS('android');
        mockedUnlink
            .mockRejectedValueOnce(new Error('EACCES'))
            .mockResolvedValueOnce(undefined);

        await expect(clearAllData()).resolves.toBeUndefined();

        expect(unlinked()).toHaveLength(2);
    });

    it('still finishes the wipe when Downloads cannot be listed', async () => {
        setPlatformOS('android');
        mockedReadDir.mockRejectedValue(new Error('EACCES'));

        await expect(clearAllData()).resolves.toBeUndefined();

        expect(mockedUnlink).not.toHaveBeenCalled();
        expect(MigrationUtils.clearConfirmedFlags).toHaveBeenCalled();
    });

    it('does not list Downloads on iOS, where the export is not saved there', async () => {
        await clearAllData();

        expect(mockedReadDir).not.toHaveBeenCalledWith('/public-downloads');
        expect(mockedUnlink).not.toHaveBeenCalled();
    });
});

describe('clearAllData orphaned key material (KEY-006 regression)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockedStorageGetItem.mockResolvedValue(null);
        mockedDeleteLndWallet.mockResolvedValue(true);
        mockedDeleteLdkNodeWallet.mockResolvedValue(undefined);
    });

    it('clears the LDK-node-namespaced Cashu seed phrase (== wallet mnemonic)', async () => {
        mockedStorageGetItem.mockImplementation(
            settingsWithNodes([
                { implementation: 'ldk-node', ldkNodeDir: 'ldk-node-xyz' }
            ]).getItem
        );

        await clearAllData();

        // Previously only lndDir was iterated, so this key survived a full wipe
        expect(removedKeys()).toContain('ldk-node-xyz-cashu-seed-phrase');
    });

    it('clears the settings the keychain purge moved out of iCloud', async () => {
        mockedStorageGetItem.mockImplementation(settingsWithNodes([]).getItem);

        await clearAllData();

        // unprefixed, device-local: cleared by clearKey's legacy pass
        const cleared = (
            Keychain.resetInternetCredentials as jest.Mock
        ).mock.calls.map((call) => call[0]);
        expect(cleared).toContainEqual({
            server: 'zeus-settings-v2-icloud-copy'
        });
        expect(cleared).toContainEqual({
            server: 'zeus-settings-icloud-copy'
        });
    });

    it('clears the default "ldk" node dir Cashu data', async () => {
        mockedStorageGetItem.mockImplementation(settingsWithNodes([]).getItem);

        await clearAllData();

        expect(removedKeys()).toContain('ldk-cashu-seed-phrase');
    });

    it('clears the hashed LNC pairing credentials for an LNC node', async () => {
        const pairingPhrase = 'cherry truth mask employ box silver mass bunker';
        mockedStorageGetItem.mockImplementation(
            settingsWithNodes([
                {
                    implementation: 'lightning-node-connect',
                    pairingPhrase
                }
            ]).getItem
        );

        await clearAllData();

        const baseKey = `lnc-rn:${lncHash(pairingPhrase)}`;
        expect(removedKeys()).toContain(baseKey);
        expect(removedKeys()).toContain(`${baseKey}:host`);
    });
});

describe('clearNodeKeychainData (single-wallet deletion helper)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockedStorageGetItem.mockResolvedValue(null);
    });

    afterEach(() => {
        (EncryptedStorage.getItem as jest.Mock).mockResolvedValue(null);
        (EncryptedStorage.removeItem as jest.Mock).mockResolvedValue(undefined);
    });

    it('clears Cashu data for an embedded-lnd node dir', async () => {
        await clearNodeKeychainData({
            implementation: 'embedded-lnd',
            lndDir: 'lnd-abc'
        });

        expect(removedKeys()).toContain('lnd-abc-cashu-seed-phrase');
    });

    it('clears Cashu data for an ldk-node dir', async () => {
        await clearNodeKeychainData({
            implementation: 'ldk-node',
            ldkNodeDir: 'ldk-2'
        });

        expect(removedKeys()).toContain('ldk-2-cashu-seed-phrase');
    });

    it('falls back to the "lnd" namespace for a legacy embedded-lnd node without lndDir', async () => {
        await clearNodeKeychainData({ implementation: 'embedded-lnd' });

        expect(removedKeys()).toContain('lnd-cashu-seed-phrase');
    });

    it('falls back to the "ldk" namespace for a legacy ldk-node without ldkNodeDir', async () => {
        await clearNodeKeychainData({ implementation: 'ldk-node' });

        expect(removedKeys()).toContain('ldk-cashu-seed-phrase');
    });

    it('never clears the default namespaces for a remote node without dirs', async () => {
        await clearNodeKeychainData({ implementation: 'lnd' });

        expect(removedKeys()).not.toContain('lnd-cashu-seed-phrase');
        expect(removedKeys()).not.toContain('ldk-cashu-seed-phrase');
    });

    // An imported remote config can carry any lndDir / ldkNodeDir. Deleting
    // it must not clear the Cashu wallet of the embedded wallet that owns
    // that namespace.
    it('never clears Cashu data for node dirs on a remote node', async () => {
        await clearNodeKeychainData({
            implementation: 'lnd',
            host: 'x',
            lndDir: 'lnd',
            ldkNodeDir: 'ldk-2'
        });

        expect(removedKeys()).not.toContain('lnd-cashu-seed-phrase');
        expect(removedKeys()).not.toContain('ldk-2-cashu-seed-phrase');
        expect(
            removedKeys().filter((key: string) => key.includes('-cashu-'))
        ).toEqual([]);
    });

    it('clears hashed LNC credentials from the pairing phrase', async () => {
        const pairingPhrase = 'over hover clever trigger';
        await clearNodeKeychainData({
            implementation: 'lightning-node-connect',
            pairingPhrase
        });

        const baseKey = `lnc-rn:${lncHash(pairingPhrase)}`;
        expect(removedKeys()).toContain(baseKey);
        expect(removedKeys()).toContain(`${baseKey}:host`);
    });

    it('keeps the LNC credentials when another config uses the phrase', async () => {
        const pairingPhrase = 'over hover clever trigger';
        await clearNodeKeychainData(
            { implementation: 'lightning-node-connect', pairingPhrase },
            { keepLncCredentials: true }
        );

        const baseKey = `lnc-rn:${lncHash(pairingPhrase)}`;
        expect(removedKeys()).not.toContain(baseKey);
        expect(removedKeys()).not.toContain(`${baseKey}:host`);
    });

    // The deleted wallet's LNC client can still report keys (a pending
    // dial cannot be cancelled); its store must not write them back
    it('stops a live LNC credential store from writing the cleared keys back', async () => {
        const pairingPhrase = 'over hover clever trigger';
        const credentials = new LncCredentialStore(pairingPhrase);
        credentials.localKey = 'local-abc';
        await credentials.flushWrites();

        await clearNodeKeychainData({
            implementation: 'lightning-node-connect',
            pairingPhrase
        });
        credentials.remoteKey = 'remote-def';
        await credentials.flushWrites();

        const baseKey = `lnc-rn:${lncHash(pairingPhrase)}`;
        expect(Storage.setItem).not.toHaveBeenCalledWith(
            baseKey,
            expect.anything()
        );
        rememberCredentials(pairingPhrase);
    });

    // On Android a keychain write runs off the JS thread and can finish
    // after a reset that started later, so a write already in flight when
    // the wallet is deleted must not leave its entry behind
    it('removes a credential that an in-flight write restored after the clear', async () => {
        const pairingPhrase = 'over hover clever trigger';
        const hostKey = `lnc-rn:${lncHash(pairingPhrase)}:host`;
        const stored: Record<string, any> = {};
        const mockedSetItem = Storage.setItem as jest.Mock;
        let release: () => void = () => {};
        let started: () => void = () => {};
        const entered = new Promise<void>((resolve) => (started = resolve));
        mockedSetItem.mockImplementationOnce(
            async (key: string, value: any) => {
                started();
                await new Promise<void>((resolve) => (release = resolve));
                stored[key] = value;
                return true;
            }
        );
        mockedStorageGetItem.mockImplementation(
            async (key: string) => stored[key] ?? null
        );
        mockedStorageRemoveItem.mockImplementation(async (key: string) => {
            delete stored[key];
            return true;
        });

        try {
            const credentials = new LncCredentialStore(pairingPhrase);
            credentials.serverHost = 'lnc.zeusln.app:443';
            await entered;

            await clearNodeKeychainData({
                implementation: 'lightning-node-connect',
                pairingPhrase
            });
            release();
            await credentials.flushWrites();

            expect(stored[hostKey]).toBeUndefined();
        } finally {
            mockedStorageGetItem.mockResolvedValue(null);
            mockedStorageRemoveItem.mockResolvedValue(true);
            rememberCredentials(pairingPhrase);
        }
    });

    it('removes the legacy EncryptedStorage copies of the LNC credentials', async () => {
        const pairingPhrase = 'over hover clever trigger';
        const baseKey = `lnc-rn:${lncHash(pairingPhrase)}`;
        const legacy = new Map([
            [baseKey, '{"pairingPhrase":"over hover clever trigger"}'],
            [`${baseKey}:host`, 'mailbox.terminal.lightning.today:443']
        ]);
        (EncryptedStorage.getItem as jest.Mock).mockImplementation(
            async (key: string) => legacy.get(key) ?? null
        );

        await clearNodeKeychainData({
            implementation: 'lightning-node-connect',
            pairingPhrase
        });

        expect(EncryptedStorage.removeItem).toHaveBeenCalledWith(baseKey);
        expect(EncryptedStorage.removeItem).toHaveBeenCalledWith(
            `${baseKey}:host`
        );
    });

    it('does not call removeItem for LNC entries EncryptedStorage does not hold', async () => {
        // iOS removeItem rejects for an absent item
        await clearNodeKeychainData({
            implementation: 'lightning-node-connect',
            pairingPhrase: 'over hover clever trigger'
        });

        expect(EncryptedStorage.removeItem).not.toHaveBeenCalled();
    });

    it('still clears the keychain host entry when a legacy removal fails', async () => {
        const pairingPhrase = 'over hover clever trigger';
        const baseKey = `lnc-rn:${lncHash(pairingPhrase)}`;
        (EncryptedStorage.getItem as jest.Mock).mockResolvedValue('x');
        (EncryptedStorage.removeItem as jest.Mock).mockRejectedValueOnce(
            new Error('remove failed')
        );

        await clearNodeKeychainData({
            implementation: 'lightning-node-connect',
            pairingPhrase
        });

        expect(removedKeys()).toContain(`${baseKey}:host`);
        expect(EncryptedStorage.removeItem).toHaveBeenCalledWith(
            `${baseKey}:host`
        );
    });

    it('is a no-op for a null node', async () => {
        await expect(clearNodeKeychainData(null)).resolves.toBeUndefined();
        expect(mockedStorageRemoveItem).not.toHaveBeenCalled();
    });

    describe('swap rescue key', () => {
        const ldkMnemonic =
            'legal winner thank year wave sausage worth useful legal winner thank yellow';
        const independentKey =
            'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
        const asyncStorage = require('@react-native-async-storage/async-storage');
        const StorageModule = require('../storage');
        const ldkNode = {
            implementation: 'ldk-node',
            ldkNodeDir: 'ldk-1',
            ldkMnemonic
        };
        // keychain entries keyed '<local|sync>:<server>'
        const seedKeychain = (entries: Record<string, string>) =>
            StorageModule.getRawItem.mockImplementation(
                async (server: string, cloudSync: boolean) =>
                    entries[`${cloudSync ? 'sync' : 'local'}:${server}`] ?? null
            );
        const rawRemoved = () =>
            StorageModule.removeRawItem.mock.calls.map(
                ([server, cloudSync]: [string, boolean]) =>
                    `${cloudSync ? 'sync' : 'local'}:${server}`
            );

        beforeEach(() => {
            setPlatformOS('ios');
            StorageModule.getRawItem.mockReset().mockResolvedValue(null);
            StorageModule.removeRawItem.mockClear();
            asyncStorage.setItem.mockClear();
        });

        it("clears every copy of the rescue key and its index when it is the deleted wallet's mnemonic", async () => {
            seedKeychain({
                'local:zeus:swaps-rescue-key': ldkMnemonic,
                'sync:zeus:swaps-rescue-key': ldkMnemonic,
                'local:swaps-rescue-key': ldkMnemonic
            });

            await clearNodeKeychainData(ldkNode);

            expect(rawRemoved()).toEqual(
                expect.arrayContaining([
                    'local:zeus:swaps-rescue-key',
                    'sync:zeus:swaps-rescue-key',
                    'local:swaps-rescue-key',
                    'local:zeus:swaps-last-used-key',
                    'sync:zeus:swaps-last-used-key'
                ])
            );
            expect(asyncStorage.setItem).toHaveBeenCalledWith(
                'swaps-rescue-key-replaced',
                'true'
            );
        });

        it("clears an iCloud copy that is the deleted wallet's mnemonic when the local key is independent", async () => {
            seedKeychain({
                'local:zeus:swaps-rescue-key': independentKey,
                'sync:zeus:swaps-rescue-key': ldkMnemonic
            });

            await clearNodeKeychainData(ldkNode);

            expect(rawRemoved()).toEqual(['sync:zeus:swaps-rescue-key']);
            expect(asyncStorage.setItem).not.toHaveBeenCalled();
        });

        it('keeps an independent rescue key', async () => {
            seedKeychain({
                'local:zeus:swaps-rescue-key': independentKey,
                'sync:zeus:swaps-rescue-key': independentKey
            });

            await clearNodeKeychainData(ldkNode);

            expect(rawRemoved()).toEqual([]);
            expect(removedKeys()).not.toContain('swaps-rescue-key');
            expect(removedKeys()).not.toContain('swaps-last-used-key');
            expect(asyncStorage.setItem).not.toHaveBeenCalled();
        });
    });
});

// Reviewer follow-up on KEY-006: '<pubkey>-extended-private-keys' was not
// removed by clearAllData / clearNodeKeychainData because the pubkey is not
// in the node config. It is now re-derived from the embedded wallet's aezeed
// so deletion and (iOS) full wipes can clear the entry.
describe('legacy xprv cache purge (KEY-006 follow-up)', () => {
    const mockedDerive = deriveEmbeddedNodeId as jest.Mock;
    const NODE_ID =
        '020b4e17f82873d40c1abff7a9140b6a56c04a845e1abe6ab71ef3269836d47abd';
    const XPRV_KEY = `${NODE_ID}-extended-private-keys`;
    const seedPhrase = ['absorb', 'spawn', 'orbit', 'course'];

    beforeEach(() => {
        jest.clearAllMocks();
        mockedStorageGetItem.mockResolvedValue(null);
        mockedDeleteLndWallet.mockResolvedValue(true);
        mockedDeleteLdkNodeWallet.mockResolvedValue(undefined);
        mockedDerive.mockResolvedValue(NODE_ID);
    });

    it('clears the xprv cache on single-wallet deletion (mainnet)', async () => {
        await clearNodeKeychainData({
            implementation: 'embedded-lnd',
            lndDir: 'lnd-abc',
            seedPhrase,
            embeddedLndNetwork: 'Mainnet'
        });

        expect(mockedDerive).toHaveBeenCalledWith(seedPhrase, false);
        expect(removedKeys()).toContain(XPRV_KEY);
    });

    it('derives with coin type 1 for a Testnet wallet', async () => {
        await clearNodeKeychainData({
            implementation: 'embedded-lnd',
            lndDir: 'lnd-abc',
            seedPhrase,
            embeddedLndNetwork: 'Testnet'
        });

        expect(mockedDerive).toHaveBeenCalledWith(seedPhrase, true);
    });

    it('derives with coin type 1 for any non-mainnet network (mutinynet)', async () => {
        await clearNodeKeychainData({
            implementation: 'embedded-lnd',
            lndDir: 'lnd-abc',
            seedPhrase,
            embeddedLndNetwork: 'mutinynet'
        });

        expect(mockedDerive).toHaveBeenCalledWith(seedPhrase, true);
    });

    it('defaults a config without embeddedLndNetwork to mainnet (coin type 0)', async () => {
        await clearNodeKeychainData({
            implementation: 'embedded-lnd',
            lndDir: 'lnd-abc',
            seedPhrase
        });

        expect(mockedDerive).toHaveBeenCalledWith(seedPhrase, false);
    });

    it('does not attempt derivation without a seed phrase', async () => {
        await clearNodeKeychainData({
            implementation: 'embedded-lnd',
            lndDir: 'lnd-abc'
        });

        expect(mockedDerive).not.toHaveBeenCalled();
    });

    it('does not attempt derivation for remote nodes', async () => {
        await clearNodeKeychainData({
            implementation: 'lnd',
            seedPhrase
        });

        expect(mockedDerive).not.toHaveBeenCalled();
    });

    it('still clears the other node keys when derivation fails (custom aezeed passphrase)', async () => {
        mockedDerive.mockRejectedValueOnce(
            new Error('Decryption failed. Invalid passphrase?')
        );

        await expect(
            clearNodeKeychainData({
                implementation: 'embedded-lnd',
                lndDir: 'lnd-abc',
                seedPhrase
            })
        ).resolves.toBeUndefined();

        expect(removedKeys()).toContain('lnd-abc-cashu-seed-phrase');
        expect(removedKeys()).not.toContain(XPRV_KEY);
    });

    it('clears the xprv cache during a full wipe on iOS', async () => {
        // Platform.OS is 'ios' by default under the react-native jest preset
        mockedStorageGetItem.mockImplementation(
            settingsWithNodes([
                {
                    implementation: 'embedded-lnd',
                    lndDir: 'lnd-abc',
                    seedPhrase,
                    embeddedLndNetwork: 'Mainnet'
                }
            ]).getItem
        );

        await clearAllData();

        expect(removedKeys()).toContain(XPRV_KEY);
    });

    it('skips the scrypt-heavy derivation on an Android full wipe (backing store deletion covers it)', async () => {
        setPlatformOS('android');
        mockedStorageGetItem.mockImplementation(
            settingsWithNodes([
                {
                    implementation: 'embedded-lnd',
                    lndDir: 'lnd-abc',
                    seedPhrase,
                    embeddedLndNetwork: 'Mainnet'
                }
            ]).getItem
        );

        await clearAllData();

        expect(mockedDerive).not.toHaveBeenCalled();
    });

    // The builds that wrote the cache named it after
    // NodeInfoStore.nodeInfo.nodeId, which is undefined until LND is up
    describe('cache written before node info had loaded', () => {
        const NO_PUBKEY_XPRV_KEY = 'undefined-extended-private-keys';

        it('is cleared on single-wallet deletion', async () => {
            await clearNodeKeychainData({
                implementation: 'embedded-lnd',
                lndDir: 'lnd-abc',
                seedPhrase
            });

            expect(removedKeys()).toContain(NO_PUBKEY_XPRV_KEY);
        });

        it('is cleared when the pubkey cannot be derived', async () => {
            mockedDerive.mockRejectedValueOnce(
                new Error('Decryption failed. Invalid passphrase?')
            );

            await clearNodeKeychainData({
                implementation: 'embedded-lnd',
                lndDir: 'lnd-abc',
                seedPhrase
            });

            expect(removedKeys()).toContain(NO_PUBKEY_XPRV_KEY);
        });

        it('is left alone when a remote node is deleted', async () => {
            await clearNodeKeychainData({ implementation: 'lnd' });

            expect(removedKeys()).not.toContain(NO_PUBKEY_XPRV_KEY);
        });

        it('is cleared by a full wipe with no embedded wallet config left', async () => {
            await clearAllData();

            expect(removedKeys()).toContain(NO_PUBKEY_XPRV_KEY);
        });
    });
});

describe('clearAllData keychain backing store deletion (Android)', () => {
    const mockedExists = ReactNativeBlobUtil.fs.exists as jest.Mock;
    const mockedUnlink = ReactNativeBlobUtil.fs.unlink as jest.Mock;

    beforeEach(() => {
        jest.clearAllMocks();
        mockedStorageGetItem.mockResolvedValue(null);
        mockedExists.mockResolvedValue(true);
        mockedUnlink.mockResolvedValue(undefined);
    });

    it('deletes the DataStore file and legacy prefs as the final clearing step on Android', async () => {
        setPlatformOS('android');

        await clearAllData();

        const unlinked = mockedUnlink.mock.calls.map((call) => call[0]);
        const pbCall = unlinked.find((p: string) =>
            p.endsWith('datastore/RN_KEYCHAIN.preferences_pb')
        );
        const xmlCall = unlinked.find((p: string) =>
            p.endsWith('shared_prefs/RN_KEYCHAIN.xml')
        );
        expect(pbCall).toBeDefined();
        expect(xmlCall).toBeDefined();

        // Must be the LAST clearing action: any keychain write after this
        // would re-persist react-native-keychain's cached map, resurrecting
        // the orphans this deletion exists to kill.
        const pbCallOrder =
            mockedUnlink.mock.invocationCallOrder[unlinked.indexOf(pbCall)];
        const lastRemoveItemOrder = Math.max(
            ...mockedStorageRemoveItem.mock.invocationCallOrder
        );
        expect(pbCallOrder).toBeGreaterThan(lastRemoveItemOrder);
    });

    it('does not touch keychain files on iOS', async () => {
        // Platform.OS is 'ios' by default under the react-native jest preset
        await clearAllData();

        const unlinked = mockedUnlink.mock.calls.map((call) => call[0]);
        expect(unlinked.some((p: string) => p.includes('RN_KEYCHAIN'))).toBe(
            false
        );
    });
});

describe('clearAllData picture files', () => {
    const mockedLs = ReactNativeBlobUtil.fs.ls as jest.Mock;
    const mockedUnlink = ReactNativeBlobUtil.fs.unlink as jest.Mock;
    const unlinkedPaths = () => mockedUnlink.mock.calls.map((call) => call[0]);

    beforeEach(() => {
        jest.clearAllMocks();
        mockedStorageGetItem.mockResolvedValue(null);
        mockedLs.mockResolvedValue([]);
        mockedUnlink.mockResolvedValue(undefined);
    });

    afterAll(() => {
        mockedLs.mockResolvedValue([]);
        mockedUnlink.mockResolvedValue(undefined);
    });

    it('deletes wallet and contact pictures from the documents directory', async () => {
        mockedLs.mockImplementation(async (dir: string) =>
            dir === '/docs'
                ? [
                      'photo_1700000000000.png',
                      'photo_1700000000001.png',
                      'nostrContactPhoto_8b2c0f1e-1.png',
                      'nostrContactBanner_alice.png',
                      'ldk-node',
                      'tor_data',
                      'rescue_key.json',
                      'photo.png',
                      'photo_1700000000000.png.bak'
                  ]
                : []
        );

        await clearAllData();

        const paths = unlinkedPaths();
        expect(paths).toEqual(
            expect.arrayContaining([
                '/docs/photo_1700000000000.png',
                '/docs/photo_1700000000001.png',
                '/docs/nostrContactPhoto_8b2c0f1e-1.png',
                '/docs/nostrContactBanner_alice.png'
            ])
        );
        expect(paths).not.toContain('/docs/ldk-node');
        expect(paths).not.toContain('/docs/tor_data');
        expect(paths).not.toContain('/docs/rescue_key.json');
        expect(paths).not.toContain('/docs/photo.png');
        expect(paths).not.toContain('/docs/photo_1700000000000.png.bak');
    });

    it('keeps deleting pictures when one unlink fails', async () => {
        mockedLs.mockImplementation(async (dir: string) =>
            dir === '/docs'
                ? ['photo_1700000000000.png', 'nostrContactPhoto_abc.png']
                : []
        );
        mockedUnlink.mockImplementation(async (p: string) => {
            if (p === '/docs/photo_1700000000000.png') {
                throw new Error('EBUSY');
            }
        });

        await clearAllData();

        expect(unlinkedPaths()).toContain('/docs/nostrContactPhoto_abc.png');
    });

    it('finishes the wipe when the documents directory cannot be listed', async () => {
        mockedLs.mockRejectedValue(new Error('ENOENT'));

        await clearAllData();

        expect(mockedStorageRemoveItem).toHaveBeenCalled();
        expect(EncryptedStorage.clear).toHaveBeenCalled();
    });
});

// The NFC button stores the shared invoice or address in react-native-hce's
// shared_prefs file, which outlived the wipe.
describe('clearAllData NFC tag data (Android)', () => {
    const mockedLs = ReactNativeBlobUtil.fs.ls as jest.Mock;
    const mockedUnlink = ReactNativeBlobUtil.fs.unlink as jest.Mock;
    const prefsDir = '/docs/../shared_prefs';
    let hce: Record<string, jest.Mock>;

    beforeEach(() => {
        jest.clearAllMocks();
        mockedStorageGetItem.mockResolvedValue(null);
        mockedLs.mockImplementation(async (dir: string) =>
            dir === prefsDir
                ? ['RN_KEYCHAIN.xml', 'app.zeusln.zeus.HCE_DATA.xml']
                : []
        );
        hce = {
            getContent: jest.fn().mockResolvedValue({
                type: 'text',
                content: 'bc1qexampleaddress',
                writable: false
            }),
            setEnabled: jest.fn().mockResolvedValue(false),
            setContent: jest.fn().mockResolvedValue(null)
        };
        NativeModules.Hce = hce;
    });

    afterEach(() => {
        delete NativeModules.Hce;
        mockedLs.mockResolvedValue([]);
    });

    const unlinked = () => mockedUnlink.mock.calls.map((call) => call[0]);

    it('switches the card service off, blanks the value and deletes the file', async () => {
        setPlatformOS('android');

        await clearAllData();

        expect(hce.setEnabled).toHaveBeenCalledWith(false);
        expect(hce.setContent).toHaveBeenCalledWith({
            type: 'text',
            content: '',
            writable: false
        });
        expect(unlinked()).toContain(
            `${prefsDir}/app.zeusln.zeus.HCE_DATA.xml`
        );
        // the blank value is set before the file is deleted
        expect(hce.setContent.mock.invocationCallOrder[0]).toBeLessThan(
            mockedUnlink.mock.invocationCallOrder[
                unlinked().indexOf(`${prefsDir}/app.zeusln.zeus.HCE_DATA.xml`)
            ]
        );
    });

    it('does not write tag data when nothing was shared', async () => {
        setPlatformOS('android');
        hce.getContent.mockResolvedValue(null);

        await clearNfcTagData();

        expect(hce.setEnabled).not.toHaveBeenCalled();
        expect(hce.setContent).not.toHaveBeenCalled();
    });

    it('deletes the file when the native module is missing', async () => {
        setPlatformOS('android');
        delete NativeModules.Hce;

        await clearNfcTagData();

        expect(unlinked()).toEqual([
            `${prefsDir}/app.zeusln.zeus.HCE_DATA.xml`
        ]);
    });

    it('finishes the wipe when the native module throws', async () => {
        setPlatformOS('android');
        hce.getContent.mockRejectedValue(new Error('no HCE'));

        await clearAllData();

        expect(unlinked()).toContain(
            `${prefsDir}/app.zeusln.zeus.HCE_DATA.xml`
        );
        expect(removedKeys()).toContain('lnc-rn');
    });

    it('does nothing on iOS', async () => {
        // Platform.OS is 'ios' by default under the react-native jest preset
        await clearNfcTagData();

        expect(hce.getContent).not.toHaveBeenCalled();
        expect(mockedUnlink).not.toHaveBeenCalled();
    });
});

describe('clearAllData write latch (settings resurrection regression)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockedStorageGetItem.mockResolvedValue(null);
        mockedDeleteLndWallet.mockResolvedValue(true);
        mockedDeleteLdkNodeWallet.mockResolvedValue(undefined);
    });

    // Found on-device after a full wipe: NWC service keys (nostr secret key
    // material) survived because NostrWalletConnectStore's keys were never in
    // the wipe list.
    it('clears NWC key material and rating state', async () => {
        await clearAllData();

        expect(removedKeys()).toContain('zeus-nwc-service-keys');
        expect(removedKeys()).toContain('zeus-nwc-client-keys');
        expect(removedKeys()).toContain('zeus-nwc-connections');
        expect(removedKeys()).toContain('zeus-nwc-processed-events');
        expect(removedKeys()).toContain('successfulPaymentCount');
        expect(removedKeys()).toContain('lnurlpay:');
    });

    it('clears saved splices', async () => {
        await clearAllData();

        expect(removedKeys()).toContain('zeus-splices');
    });

    // Observed on-device: an async updateSettings landed ~20ms after the wipe
    // finished and re-persisted the full in-memory settings blob (every node
    // config) because getSettings falls back to memory on a storage miss.
    it('blocks Storage writes before clearing anything', async () => {
        const mockedBlockWrites = (Storage as any).blockWrites as jest.Mock;

        await clearAllData();

        expect(mockedBlockWrites).toHaveBeenCalled();
        expect(mockedBlockWrites.mock.invocationCallOrder[0]).toBeLessThan(
            mockedStorageRemoveItem.mock.invocationCallOrder[0]
        );
    });

    // MigrationUtils caches one-shot flags that have read 'true'. Clearing
    // EncryptedStorage deletes the flags, so the cache must be dropped after
    // it, or the next getSettings would skip migrations for the empty store
    it('drops the cached migration flags after clearing EncryptedStorage', async () => {
        const mockedClear = EncryptedStorage.clear as jest.Mock;
        const mockedClearFlags =
            MigrationUtils.clearConfirmedFlags as jest.Mock;

        await clearAllData();

        expect(mockedClearFlags).toHaveBeenCalledTimes(1);
        expect(mockedClear.mock.invocationCallOrder[0]).toBeLessThan(
            mockedClearFlags.mock.invocationCallOrder[0]
        );
    });
});

describe('clearAllData cookies and notifications', () => {
    const mockedRemoveNotifications =
        Notifications.removeAllDeliveredNotifications as jest.Mock;
    let clearCookiesSpy: jest.SpyInstance;

    beforeEach(() => {
        jest.clearAllMocks();
        mockedStorageGetItem.mockResolvedValue(null);
        clearCookiesSpy = jest
            .spyOn(Networking, 'clearCookies')
            .mockImplementation(() => {});
    });

    afterEach(() => {
        clearCookiesSpy.mockRestore();
    });

    it('clears the HTTP cookie store', async () => {
        await clearAllData();

        expect(clearCookiesSpy).toHaveBeenCalledTimes(1);
    });

    it('does not wait for the cookie callback, which Android may never call', async () => {
        // the mock never invokes the callback
        await expect(clearAllData()).resolves.toBeUndefined();
    });

    it('removes delivered notifications', async () => {
        await clearAllData();

        expect(mockedRemoveNotifications).toHaveBeenCalledTimes(1);
    });

    it('finishes the wipe when clearing cookies throws', async () => {
        clearCookiesSpy.mockImplementation(() => {
            throw new Error('no Networking module');
        });

        await clearAllData();

        expect(mockedRemoveNotifications).toHaveBeenCalledTimes(1);
        expect(removedKeys()).toContain('lnc-rn');
    });

    it('finishes the wipe when removing notifications throws', async () => {
        mockedRemoveNotifications.mockImplementationOnce(() => {
            throw new Error('no notification service');
        });

        await clearAllData();

        expect(removedKeys()).toContain('lnc-rn');
    });
});

describe('clearAllData channel database staging files', () => {
    const mockedPurgeChannelDbStagingFiles =
        purgeChannelDbStagingFiles as jest.Mock;

    beforeEach(() => {
        jest.clearAllMocks();
        mockedStorageGetItem.mockResolvedValue(null);
    });

    it('deletes staged channel database copies for an embedded LND wallet', async () => {
        mockedStorageGetItem.mockImplementation(
            settingsWithNodes([
                { implementation: 'embedded-lnd', lndDir: 'lnd-abc' }
            ]).getItem
        );

        await clearAllData();

        expect(mockedPurgeChannelDbStagingFiles).toHaveBeenCalledTimes(1);
    });

    it('deletes staged channel database copies when no wallet is configured', async () => {
        await clearAllData();

        expect(mockedPurgeChannelDbStagingFiles).toHaveBeenCalledTimes(1);
    });
});

describe('Cashu key clearing completeness', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockedStorageGetItem.mockResolvedValue(null);
    });

    // Found on-device: '<nodeDir>-cashu-original-seed-version' survived wallet
    // deletion because CashuStore had grown keys the clear list never learned
    // about. Scan the store's source so the next new key fails this test
    // instead of surviving a wipe.
    it('CASHU_KEY_SUFFIXES covers every -cashu- key CashuStore writes', () => {
        const source = fs.readFileSync(
            path.join(__dirname, '../stores/CashuStore.ts'),
            'utf8'
        );
        const found = Array.from(
            source.matchAll(/-cashu-([A-Za-z0-9-]+)/g),
            (m) => m[1]
        );
        const missing = [...new Set(found)].filter(
            (suffix) => !CASHU_KEY_SUFFIXES.includes(suffix)
        );
        expect(missing).toEqual([]);
    });

    it('clears the keys the on-device test found surviving', async () => {
        await clearNodeKeychainData({
            implementation: 'embedded-lnd',
            lndDir: 'lnd-abc'
        });

        expect(removedKeys()).toContain('lnd-abc-cashu-original-seed-version');
        expect(removedKeys()).toContain('lnd-abc-cashu-offline-pending-tokens');
        expect(removedKeys()).toContain('lnd-abc-cashu-offline-spent-tokens');
    });

    it('clears legacy per-mint wallet keys using the mint list read before clearing', async () => {
        mockedStorageGetItem.mockImplementation((key: string) =>
            key === 'lnd-abc-cashu-mintUrls'
                ? Promise.resolve(JSON.stringify(['https://mint.example']))
                : Promise.resolve(null)
        );

        await clearNodeKeychainData({
            implementation: 'embedded-lnd',
            lndDir: 'lnd-abc'
        });

        expect(removedKeys()).toContain('lnd-abc==https://mint.example-proofs');
        expect(removedKeys()).toContain(
            'lnd-abc==https://mint.example-counter'
        );
    });
});

describe('deleteNodeDataDirectoryWithRetry (single-wallet deletion path)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockedSleep.mockResolvedValue(undefined);
    });

    it('retries a failed embedded-lnd directory deletion and reports success', async () => {
        mockedDeleteLndWallet
            .mockResolvedValueOnce(false)
            .mockResolvedValueOnce(false)
            .mockResolvedValueOnce(true);

        const result = await deleteNodeDataDirectoryWithRetry({
            implementation: 'embedded-lnd',
            lndDir: 'lnd-abc'
        });

        expect(result).toBe(true);
        expect(mockedDeleteLndWallet).toHaveBeenCalledTimes(3);
        expect(mockedDeleteLndWallet).toHaveBeenCalledWith('lnd-abc');
    });

    it('gives up after the attempt limit and reports failure', async () => {
        mockedDeleteLndWallet.mockResolvedValue(false);

        const result = await deleteNodeDataDirectoryWithRetry({
            implementation: 'embedded-lnd',
            lndDir: 'lnd-abc'
        });

        expect(result).toBe(false);
        expect(mockedDeleteLndWallet).toHaveBeenCalledTimes(3);
    });

    it('stops the LDK node before deleting its directory', async () => {
        mockedStopLdkNode.mockResolvedValue(undefined);
        mockedDeleteLdkNodeWallet.mockResolvedValue(undefined);

        const result = await deleteNodeDataDirectoryWithRetry({
            implementation: 'ldk-node',
            ldkNodeDir: 'ldk-2'
        });

        expect(result).toBe(true);
        expect(mockedStopLdkNode).toHaveBeenCalled();
        expect(mockedDeleteLdkNodeWallet).toHaveBeenCalledWith('ldk-2');
    });

    it.each(['..', '../victim', '../../files', 'a/b'])(
        'never deletes an ldk-node directory named %j',
        async (ldkNodeDir) => {
            const result = await deleteNodeDataDirectoryWithRetry({
                implementation: 'ldk-node',
                ldkNodeDir
            });

            expect(result).toBe(true);
            expect(mockedStopLdkNode).not.toHaveBeenCalled();
            expect(mockedDeleteLdkNodeWallet).not.toHaveBeenCalled();
        }
    );

    it.each(['..', '../victim', 'a/b'])(
        'never deletes an embedded-lnd directory named %j',
        async (lndDir) => {
            const result = await deleteNodeDataDirectoryWithRetry({
                implementation: 'embedded-lnd',
                lndDir
            });

            expect(result).toBe(true);
            expect(mockedDeleteLndWallet).not.toHaveBeenCalled();
        }
    );
});

describe('CDK database deletion', () => {
    const mockedLs = ReactNativeBlobUtil.fs.ls as jest.Mock;
    const mockedExists = ReactNativeBlobUtil.fs.exists as jest.Mock;
    const mockedUnlink = ReactNativeBlobUtil.fs.unlink as jest.Mock;
    const unlinkedPaths = () => mockedUnlink.mock.calls.map((call) => call[0]);

    const mockedIsAvailable = CashuDevKit.isAvailable as jest.Mock;
    const mockedDeleteWalletDatabase =
        CashuDevKit.deleteWalletDatabase as jest.Mock;
    const mockedCloseWalletDatabase =
        CashuDevKit.closeWalletDatabase as jest.Mock;

    // Dispose must precede every unlink: a POSIX unlink under a live handle
    // succeeds while leaving the proofs readable through that connection.
    const disposedBeforeFirstUnlink = (disposeMock: jest.Mock) =>
        disposeMock.mock.invocationCallOrder[0] <
        mockedUnlink.mock.invocationCallOrder[0];

    beforeEach(() => {
        jest.clearAllMocks();
        mockedStorageGetItem.mockResolvedValue(null);
        mockedLs.mockResolvedValue([]);
        mockedExists.mockResolvedValue(false);
        mockedUnlink.mockResolvedValue(undefined);
        mockedIsAvailable.mockReturnValue(true);
        mockedDeleteWalletDatabase.mockResolvedValue(true);
        mockedCloseWalletDatabase.mockResolvedValue(true);
    });

    describe('clearCDKDatabase (full-wipe sweep)', () => {
        it('sweeps legacy, per-wallet, and WAL/SHM sidecar files', async () => {
            mockedLs.mockResolvedValue([
                'cashu_wallet.db',
                'cashu_wallet_0123456789abcdef.db',
                'cashu_wallet_0123456789abcdef.db-wal',
                'cashu_wallet_0123456789abcdef.db-shm',
                'unrelated.db'
            ]);

            await clearCDKDatabase();

            const paths = unlinkedPaths();
            expect(paths).toHaveLength(4);
            expect(paths.every((p) => p.includes('cashu_wallet'))).toBe(true);
            expect(paths.some((p) => p.includes('unrelated'))).toBe(false);
        });

        it('keeps sweeping when one unlink fails', async () => {
            mockedLs.mockResolvedValue([
                'cashu_wallet_a.db',
                'cashu_wallet_b.db'
            ]);
            mockedUnlink
                .mockRejectedValueOnce(new Error('EBUSY'))
                .mockResolvedValue(undefined);

            await clearCDKDatabase();

            expect(mockedUnlink).toHaveBeenCalledTimes(2);
        });

        it('drops the live CDK handles before unlinking anything', async () => {
            mockedLs.mockResolvedValue(['cashu_wallet_a.db']);

            await clearCDKDatabase();

            expect(mockedDeleteWalletDatabase).toHaveBeenCalled();
            expect(disposedBeforeFirstUnlink(mockedDeleteWalletDatabase)).toBe(
                true
            );
        });

        // The prefix sweep is strictly broader than the native delete (it
        // catches every wallet's hashed db, not just the tracked one), so a
        // dispose failure must never abort it.
        it('still sweeps when disposing the handles throws', async () => {
            mockedDeleteWalletDatabase.mockRejectedValue(
                new Error('NO_WALLET')
            );
            mockedLs.mockResolvedValue([
                'cashu_wallet_a.db',
                'cashu_wallet_b.db'
            ]);

            await clearCDKDatabase();

            expect(mockedUnlink).toHaveBeenCalledTimes(2);
        });

        it('sweeps without disposing when the native module is absent', async () => {
            mockedIsAvailable.mockReturnValue(false);
            mockedLs.mockResolvedValue(['cashu_wallet_a.db']);

            await clearCDKDatabase();

            expect(mockedDeleteWalletDatabase).not.toHaveBeenCalled();
            expect(mockedUnlink).toHaveBeenCalledTimes(1);
        });
    });

    describe('clearCDKDatabaseForNode (single-wallet deletion)', () => {
        // Must match the native modules (CashuDevKitModule.kt/.swift):
        // first 8 bytes of sha256(space-joined mnemonic) as hex
        const walletDbHash = (mnemonic: string) =>
            createHash('sha256')
                .update(mnemonic, 'utf8')
                .digest('hex')
                .slice(0, 16);

        it('deletes the db and sidecars derived from the stored cashu seed', async () => {
            const words = ['abandon', 'ability', 'able', 'about'];
            mockedStorageGetItem.mockImplementation((key: string) =>
                key === 'lnd-abc-cashu-seed-phrase'
                    ? Promise.resolve(JSON.stringify(words))
                    : Promise.resolve(null)
            );
            mockedExists.mockResolvedValue(true);

            await clearCDKDatabaseForNode({
                implementation: 'embedded-lnd',
                lndDir: 'lnd-abc'
            });

            const expected = `cashu_wallet_${walletDbHash(words.join(' '))}.db`;
            const paths = unlinkedPaths();
            expect(paths.some((p) => p.endsWith(expected))).toBe(true);
            expect(paths.some((p) => p.endsWith(`${expected}-wal`))).toBe(true);
            expect(paths.some((p) => p.endsWith(`${expected}-shm`))).toBe(true);
        });

        // Like the CASHU_KEY_SUFFIXES guard above: clearCDKDatabaseForNode
        // reconstructs filenames the native modules created, so the hashing
        // convention (first 8 bytes of sha256(mnemonic) as hex) must stay in
        // lockstep with CashuDevKitModule.kt/.swift. Scan both sources so a
        // convention change fails here instead of silently orphaning dbs.
        it('matches the Android CDK filename hashing convention', () => {
            const source = fs.readFileSync(
                path.join(
                    __dirname,
                    '../android/app/src/main/java/com/zeus/cashudevkit/CashuDevKitModule.kt'
                ),
                'utf8'
            );
            expect(source).toContain('MessageDigest.getInstance("SHA-256")');
            expect(source).toContain('hashBytes.take(8)');
            expect(source).toContain('"cashu_wallet_$hashHex.db"');
        });

        it('matches the iOS CDK filename hashing convention', () => {
            const source = fs.readFileSync(
                path.join(
                    __dirname,
                    '../ios/CashuDevKit/CashuDevKitModule.swift'
                ),
                'utf8'
            );
            expect(source).toContain('CC_SHA256(');
            expect(source).toContain('hash.prefix(8)');
            expect(source).toContain('cashu_wallet_\\(hashHex).db');
        });

        it('reconstructs the filename from a fixed vector, independent of hash.js', async () => {
            // sha256('abandon ability able about') =
            // 2364a17ff3507501df1e6385392fce14825bc0cf6e096543633d9df08c13bf8c
            mockedStorageGetItem.mockImplementation((key: string) =>
                key === 'lnd-abc-cashu-seed-phrase'
                    ? Promise.resolve(
                          JSON.stringify([
                              'abandon',
                              'ability',
                              'able',
                              'about'
                          ])
                      )
                    : Promise.resolve(null)
            );
            mockedExists.mockResolvedValue(true);

            await clearCDKDatabaseForNode({
                implementation: 'embedded-lnd',
                lndDir: 'lnd-abc'
            });

            expect(
                unlinkedPaths().some((p) =>
                    p.endsWith('cashu_wallet_2364a17ff3507501.db')
                )
            ).toBe(true);
        });

        it('uses the ldk default namespace for a legacy ldk-node config', async () => {
            mockedStorageGetItem.mockImplementation((key: string) =>
                key === 'ldk-cashu-seed-phrase'
                    ? Promise.resolve(JSON.stringify(['some', 'words']))
                    : Promise.resolve(null)
            );
            mockedExists.mockResolvedValue(true);

            await clearCDKDatabaseForNode({ implementation: 'ldk-node' });

            expect(mockedUnlink).toHaveBeenCalled();
            expect(mockedStorageGetItem).toHaveBeenCalledWith(
                'ldk-cashu-seed-phrase'
            );
        });

        it('never deletes databases for a remote node (shared default namespace)', async () => {
            mockedStorageGetItem.mockResolvedValue(
                JSON.stringify(['some', 'words'])
            );
            mockedExists.mockResolvedValue(true);

            await clearCDKDatabaseForNode({ implementation: 'lnd' });

            expect(mockedUnlink).not.toHaveBeenCalled();
        });

        it('is a no-op when no cashu seed is stored', async () => {
            await clearCDKDatabaseForNode({
                implementation: 'embedded-lnd',
                lndDir: 'lnd-abc'
            });

            expect(mockedUnlink).not.toHaveBeenCalled();
            expect(mockedCloseWalletDatabase).not.toHaveBeenCalled();
        });

        // This runs for the ACTIVE wallet too: deleteNodeConfig stops
        // LND/LDK first, neither of which closes the CDK connection. The
        // "is this the open database" check lives in closeWalletDatabase on
        // the native side, atomic with the teardown under the module's lock:
        // a JS-side getDatabasePath() check would leave a window where a
        // wallet switch retargets the dispose at the newly opened wallet's
        // database. What this suite can prove is the call shape - the
        // basename argument, the ordering against the unlinks, and the
        // failure paths; the atomicity itself is native.
        describe('native handle disposal', () => {
            const seedWords = ['abandon', 'ability', 'able', 'about'];
            const seedDbFile = `cashu_wallet_${walletDbHash(
                seedWords.join(' ')
            )}.db`;

            const deleteThisWallet = () =>
                clearCDKDatabaseForNode({
                    implementation: 'embedded-lnd',
                    lndDir: 'lnd-abc'
                });

            beforeEach(() => {
                mockedStorageGetItem.mockImplementation((key: string) =>
                    key === 'lnd-abc-cashu-seed-phrase'
                        ? Promise.resolve(JSON.stringify(seedWords))
                        : Promise.resolve(null)
                );
                mockedExists.mockResolvedValue(true);
            });

            // Basename, not a path: native tracks the resolved absolute
            // filesDir while JS builds `${DocumentDir}/../files`, so any
            // path form would never match on the native side.
            it('disposes via the atomic check-and-close, basename only, before unlinking', async () => {
                await deleteThisWallet();

                expect(mockedCloseWalletDatabase).toHaveBeenCalledWith(
                    seedDbFile
                );
                expect(
                    disposedBeforeFirstUnlink(mockedCloseWalletDatabase)
                ).toBe(true);
                // The blunt instrument stays reserved for the full wipe: it
                // unlinks whatever db is open, so calling it here while a
                // different wallet is warm would destroy that wallet's proofs
                expect(mockedDeleteWalletDatabase).not.toHaveBeenCalled();
            });

            it('still unlinks when nothing was disposed (different or no wallet open)', async () => {
                mockedCloseWalletDatabase.mockResolvedValue(false);

                await deleteThisWallet();

                expect(
                    unlinkedPaths().some((p) => p.endsWith(seedDbFile))
                ).toBe(true);
            });

            it('still unlinks when the dispose call throws', async () => {
                mockedCloseWalletDatabase.mockRejectedValue(
                    new Error('NO_WALLET')
                );

                await deleteThisWallet();

                expect(
                    unlinkedPaths().some((p) => p.endsWith(seedDbFile))
                ).toBe(true);
            });

            it('unlinks without disposing when the native module is absent', async () => {
                mockedIsAvailable.mockReturnValue(false);

                await deleteThisWallet();

                expect(mockedCloseWalletDatabase).not.toHaveBeenCalled();
                expect(
                    unlinkedPaths().some((p) => p.endsWith(seedDbFile))
                ).toBe(true);
            });

            // Lockstep guards in the style of the filename-hashing scans
            // above: the wrapper calls closeWalletDatabase, so its absence
            // from either native module (or the ObjC bridge) would fail only
            // on-device. Assert the atomicity carrier too - the compare must
            // sit inside the same synchronized/queue block as the teardown.
            it('is implemented atomically in the Android module', () => {
                const source = fs.readFileSync(
                    path.join(
                        __dirname,
                        '../android/app/src/main/java/com/zeus/cashudevkit/CashuDevKitModule.kt'
                    ),
                    'utf8'
                );
                expect(source).toContain('fun closeWalletDatabase');
                const body = source.slice(
                    source.indexOf('fun closeWalletDatabase')
                );
                expect(
                    body.indexOf('synchronized(handleLock)')
                ).toBeGreaterThan(-1);
                expect(body.indexOf('synchronized(handleLock)')).toBeLessThan(
                    body.indexOf('takeHandlesLocked()')
                );
            });

            it('is implemented atomically in the iOS module and bridged', () => {
                const source = fs.readFileSync(
                    path.join(
                        __dirname,
                        '../ios/CashuDevKit/CashuDevKitModule.swift'
                    ),
                    'utf8'
                );
                expect(source).toContain('func closeWalletDatabase');
                const body = source.slice(
                    source.indexOf('func closeWalletDatabase')
                );
                expect(body.indexOf('walletQueue.sync')).toBeGreaterThan(-1);
                expect(body.indexOf('walletQueue.sync')).toBeLessThan(
                    body.indexOf('lastPathComponent')
                );

                const bridge = fs.readFileSync(
                    path.join(
                        __dirname,
                        '../ios/CashuDevKit/CashuDevKitModule.m'
                    ),
                    'utf8'
                );
                expect(bridge).toContain('closeWalletDatabase:');
            });

            // getWallet's lazy insert is the one wallet-map write outside
            // the locked teardown/init paths: created from a repo read taken
            // before the lock, it can land after a teardown drained the map
            // and park an undestroyed handle that keeps the unlinked
            // database open until the next init. Assert the insert sits
            // behind a same-repo check inside the lock/queue, and that it is
            // first-wins: two callers racing the first access to the same
            // mint must not overwrite (and thereby orphan) the earlier
            // handle.
            it('guards the lazy wallet-map insert in the Android module', () => {
                const source = fs.readFileSync(
                    path.join(
                        __dirname,
                        '../android/app/src/main/java/com/zeus/cashudevkit/CashuDevKitModule.kt'
                    ),
                    'utf8'
                );
                const body = source.slice(
                    source.indexOf('suspend fun getWallet')
                );
                expect(
                    body.indexOf('synchronized(handleLock)')
                ).toBeGreaterThan(-1);
                expect(body.indexOf('repo === currentRepo')).toBeGreaterThan(
                    -1
                );
                expect(body.indexOf('synchronized(handleLock)')).toBeLessThan(
                    body.indexOf('wallets[normalized] = wallet')
                );
                expect(body.indexOf('repo === currentRepo')).toBeLessThan(
                    body.indexOf('wallets[normalized] = wallet')
                );
                const recheck = body.indexOf('wallets[normalized] ?:');
                expect(recheck).toBeGreaterThan(
                    body.indexOf('synchronized(handleLock)')
                );
                expect(recheck).toBeLessThan(
                    body.indexOf('wallets[normalized] = wallet')
                );
            });

            it('guards the lazy wallet-map insert in the iOS module', () => {
                const source = fs.readFileSync(
                    path.join(
                        __dirname,
                        '../ios/CashuDevKit/CashuDevKitModule.swift'
                    ),
                    'utf8'
                );
                const body = source.slice(source.indexOf('func getWallet'));
                expect(body.indexOf('self.repo === repo')).toBeGreaterThan(-1);
                expect(body.indexOf('self.repo === repo')).toBeLessThan(
                    body.indexOf('wallets[normalized] = wallet')
                );
                const recheck = body.indexOf(
                    'if let existing = wallets[normalized]'
                );
                expect(recheck).toBeGreaterThan(
                    body.indexOf('self.repo === repo')
                );
                expect(recheck).toBeLessThan(
                    body.indexOf('wallets[normalized] = wallet')
                );
            });
        });
    });
});

describe('blockNavigationDuringWipe (mid-wipe navigation guard)', () => {
    // Reported on-device (PR #4328): during the wipe's loading state the user
    // could still leave the screen - hardware/gesture back exits the app from
    // the lockscreen or pops the Tools screen while the wipe runs beneath it.
    const makeNavigation = () => {
        const removeBeforeRemove = jest.fn();
        const navigation = {
            setOptions: jest.fn(),
            addListener: jest.fn().mockReturnValue(removeBeforeRemove)
        };
        return { navigation, removeBeforeRemove };
    };

    let backSubscription: { remove: jest.Mock };
    let backHandlerSpy: jest.SpyInstance;

    beforeEach(() => {
        backSubscription = { remove: jest.fn() };
        backHandlerSpy = jest
            .spyOn(BackHandler, 'addEventListener')
            .mockReturnValue(backSubscription as any);
    });

    afterEach(() => {
        backHandlerSpy.mockRestore();
    });

    it('swallows hardware back presses for the duration of the wipe', () => {
        const { navigation } = makeNavigation();

        blockNavigationDuringWipe(navigation);

        expect(backHandlerSpy).toHaveBeenCalledWith(
            'hardwareBackPress',
            expect.any(Function)
        );
        // returning true stops the event before the App-level handler can
        // exit the app (lockscreen) or pop the screen (Tools)
        const handler = backHandlerSpy.mock.calls[0][1];
        expect(handler()).toBe(true);
    });

    it('blocks removal of the screen from the navigation stack', () => {
        const { navigation } = makeNavigation();

        blockNavigationDuringWipe(navigation);

        expect(navigation.addListener).toHaveBeenCalledWith(
            'beforeRemove',
            expect.any(Function)
        );
        const listener = navigation.addListener.mock.calls[0][1];
        const event = { preventDefault: jest.fn() };
        listener(event);
        expect(event.preventDefault).toHaveBeenCalled();
    });

    it('disables the iOS back-swipe gesture', () => {
        const { navigation } = makeNavigation();

        blockNavigationDuringWipe(navigation);

        expect(navigation.setOptions).toHaveBeenCalledWith({
            gestureEnabled: false
        });
    });

    it('releases every guard through the returned function', () => {
        const { navigation, removeBeforeRemove } = makeNavigation();

        const release = blockNavigationDuringWipe(navigation);
        release();

        expect(backSubscription.remove).toHaveBeenCalled();
        expect(removeBeforeRemove).toHaveBeenCalled();
    });
});
