import * as Keychain from 'react-native-keychain';
import AsyncStorage from '@react-native-async-storage/async-storage';
import EncryptedStorage from 'react-native-encrypted-storage';
import ReactNativeBlobUtil from 'react-native-blob-util';
import RNFS from 'react-native-fs';
import { Notifications } from 'react-native-notifications';
// @ts-ignore: Networking is exported at runtime but missing from the legacy typings
import { BackHandler, NativeModules, Networking, Platform } from 'react-native';
import CashuDevKit from '../cashu-cdk';
import Storage, { getInternetPasswordServers, removeRawItem } from '../storage';

import {
    STORAGE_KEY,
    CURRENCY_CODES_KEY,
    LEGACY_CURRENCY_CODES_KEY,
    FAVORITE_CURRENCIES_KEY
} from '../stores/SettingsStore';
import { NOTES_KEY, LEGACY_NOTES_KEY } from '../stores/NotesStore';
import { CONTACTS_KEY, LEGACY_CONTACTS_KEY } from '../stores/ContactStore';
import {
    LAST_CHANNEL_BACKUP_STATUS,
    LAST_CHANNEL_BACKUP_TIME,
    LEGACY_LAST_CHANNEL_BACKUP_STATUS,
    LEGACY_LAST_CHANNEL_BACKUP_TIME
} from '../stores/ChannelBackupStore';
import {
    ADDRESS_ACTIVATED_STRING,
    HASHES_STORAGE_STRING,
    LEGACY_ADDRESS_ACTIVATED_STRING,
    LEGACY_HASHES_STORAGE_STRING
} from '../stores/LightningAddressStore';
import {
    POS_HIDDEN_KEY,
    POS_STANDALONE_KEY,
    LEGACY_POS_HIDDEN_KEY,
    LEGACY_POS_STANDALONE_KEY
} from '../stores/PosStore';
import {
    CATEGORY_KEY,
    PRODUCT_KEY,
    LEGACY_CATEGORY_KEY,
    LEGACY_PRODUCT_KEY
} from '../stores/InventoryStore';
import { UNIT_KEY, LEGACY_UNIT_KEY } from '../stores/UnitsStore';
import {
    HIDDEN_ACCOUNTS_KEY,
    LEGACY_HIDDEN_ACCOUNTS_KEY
} from '../stores/UTXOsStore';
import { LSPS_ORDERS_KEY, LEGACY_LSPS1_ORDERS_KEY } from '../stores/LSPStore';
import {
    ACTIVITY_FILTERS_KEY,
    LEGACY_ACTIVITY_FILTERS_KEY
} from '../stores/ActivityStore';
import MigrationUtils, { IS_BACKED_UP_KEY } from '../utils/MigrationUtils';
import {
    SWAPS_KEY,
    REVERSE_SWAPS_KEY,
    SWAPS_RESCUE_KEY,
    SWAPS_LAST_USED_KEY,
    purgeLegacyRescueKeyFiles,
    unlinkRescueKeyStagingFile
} from '../utils/SwapUtils';
import { purgeNodeConfigStagingFiles } from '../utils/NodeConfigStagingUtils';
import { retireWalletSeedRescueKeyCopies } from './RescueKeyRetirementUtils';
import {
    CHANNEL_DB_EXPORT_REGEX,
    purgeChannelExportStaging,
    purgeLegacyChannelExports
} from '../utils/ChannelExportStagingUtils';
import {
    NWC_CONNECTIONS_KEY,
    NWC_CLIENT_KEYS,
    NWC_SERVICE_KEYS,
    NWC_PROCESSED_EVENTS_KEY,
    NWC_CASHU_ENABLED,
    NWC_LUD16_ENABLED,
    NWC_PERSISTENT_SERVICE_ENABLED
} from '../stores/NostrWalletConnectStore';
import { PAYMENT_COUNT_KEY, RATING_DISMISSED_KEY } from '../utils/RatingUtils';
import { SPLICES_KEY } from '../utils/SpliceUtils';
import { deriveEmbeddedNodeId } from './AezeedUtils';
import { purgeChannelDbStagingFiles } from './ChannelMigrationUtils';
import { deleteLndWallet } from './LndMobileUtils';
import {
    deleteLdkNodeWallet,
    getLdkNodeBaseDirectory,
    stopLdkNode
} from './LdkNodeUtils';
import { isValidNodeDir } from './NodeDirUtils';
import { SETTINGS_ICLOUD_COPY_KEYS } from './KeychainPurgeUtils';
import {
    purgeLegacyActivityCsvExports,
    purgeCsvShareStaging
} from './ActivityCsvUtils';
import { purgeLegacyNodeConfigExports } from './NodeConfigUtils';
import { sleep } from './SleepUtils';
import { forgetCredentials } from '../backends/LNC/credentialStore';
import { sha256StringToHex } from './HashingUtils';
import { clearTorData } from './TorUtils';

// LNC credentials are persisted by backends/LNC/credentialStore.ts under
// `lnc-rn:<sha256(pairingPhrase)>` and `...:host`. Reconstruct those keys from
// each node's pairing phrase so a wipe removes them (clearing the literal
// `lnc-rn` prefix alone never matches the hashed keys).
const LNC_STORAGE_KEY = 'lnc-rn';
const lncHash = (value: string) => sha256StringToHex(value);

const KEY_PREFIX = 'zeus:';

// All known storage keys that need to be cleared (both new and legacy)
const STORAGE_KEYS = [
    // Current keys
    STORAGE_KEY,
    // Legacy settings the keychain purge moved out of iCloud
    ...SETTINGS_ICLOUD_COPY_KEYS,
    CONTACTS_KEY,
    NOTES_KEY,
    LAST_CHANNEL_BACKUP_STATUS,
    LAST_CHANNEL_BACKUP_TIME,
    ADDRESS_ACTIVATED_STRING,
    HASHES_STORAGE_STRING,
    POS_HIDDEN_KEY,
    POS_STANDALONE_KEY,
    CATEGORY_KEY,
    PRODUCT_KEY,
    UNIT_KEY,
    HIDDEN_ACCOUNTS_KEY,
    CURRENCY_CODES_KEY,
    FAVORITE_CURRENCIES_KEY,
    ACTIVITY_FILTERS_KEY,
    IS_BACKED_UP_KEY,
    LSPS_ORDERS_KEY,
    SWAPS_KEY,
    REVERSE_SWAPS_KEY,
    SWAPS_RESCUE_KEY,
    SWAPS_LAST_USED_KEY,
    SPLICES_KEY,
    // NWC service and client key material (nostr secret keys) plus flags
    NWC_CONNECTIONS_KEY,
    NWC_CLIENT_KEYS,
    NWC_SERVICE_KEYS,
    NWC_PROCESSED_EVENTS_KEY,
    NWC_CASHU_ENABLED,
    NWC_LUD16_ENABLED,
    NWC_PERSISTENT_SERVICE_ENABLED,
    // Rating prompt state
    PAYMENT_COUNT_KEY,
    RATING_DISMISSED_KEY,
    // LnurlPayStore writes 'lnurlpay:<paymentHash>' entries with no index to
    // enumerate them; at least clear the bare key written when a hash is
    // undefined. Hash-keyed entries are left to the wholesale keychain
    // clears in step 8.
    'lnurlpay:',
    // Legacy xprv cache written before node info had loaded (see
    // clearNodeKeychainData). Listed here too: its wallet's config may be gone.
    'undefined-extended-private-keys',
    // Legacy keys
    LEGACY_CONTACTS_KEY,
    LEGACY_NOTES_KEY,
    LEGACY_LAST_CHANNEL_BACKUP_STATUS,
    LEGACY_LAST_CHANNEL_BACKUP_TIME,
    LEGACY_ADDRESS_ACTIVATED_STRING,
    LEGACY_HASHES_STORAGE_STRING,
    LEGACY_POS_HIDDEN_KEY,
    LEGACY_POS_STANDALONE_KEY,
    LEGACY_CATEGORY_KEY,
    LEGACY_PRODUCT_KEY,
    LEGACY_UNIT_KEY,
    LEGACY_HIDDEN_ACCOUNTS_KEY,
    LEGACY_CURRENCY_CODES_KEY,
    LEGACY_ACTIVITY_FILTERS_KEY,
    LEGACY_LSPS1_ORDERS_KEY,
    // Other known keys
    'backup-complete',
    'backup-complete-v2'
];

// Durable record that a wipe has started. Storage's write latch lives in JS
// memory only, so if the process ends mid-wipe (app killed, crash, OS kill)
// the next launch would load whatever the wipe had not reached yet,
// including the settings blob, which is cleared late. Kept in
// EncryptedStorage: the write latch does not cover it, and on Android a
// write there cannot re-create the keychain backing store deleted in step 8.
const WIPE_PENDING_KEY = 'wipe-pending';

// Set while clearAllData() runs in this JS context, so a wipe in progress
// is not reported as an interrupted one
let wipeRunning = false;

/**
 * Saves the pending-wipe record. clearAllData() saves it itself; the
 * Lockscreen also saves it as soon as it decides to wipe, before anything
 * on screen changes, so the decision is on disk before the user can see it.
 */
export async function markWipePending(): Promise<void> {
    try {
        await EncryptedStorage.setItem(WIPE_PENDING_KEY, 'true');
    } catch (e) {
        console.warn('[ClearData] Error recording the pending wipe:', e);
    }
}

/**
 * Whether a clearAllData() started by an earlier launch did not finish.
 * Checked at startup before settings are loaded or a credential is
 * accepted; the Lockscreen then runs clearAllData() again. Every step is
 * idempotent, and the settings blob is cleared after the node data it
 * lists, so a second run finishes what the first one left.
 */
export async function isWipePending(): Promise<boolean> {
    if (wipeRunning) return false;
    try {
        return (await EncryptedStorage.getItem(WIPE_PENDING_KEY)) === 'true';
    } catch (e) {
        console.warn('[ClearData] Error reading the pending wipe record:', e);
        return false;
    }
}

/**
 * Pins the user to the current screen while a wipe runs. clearAllData()
 * takes tens of seconds on device, and both wipe surfaces sit on screens
 * the user can otherwise leave mid-wipe: hardware/gesture back either
 * exits the app (Lockscreen, via the App-level loginRequired handler) or
 * pops back into an app whose data is being destroyed underneath it
 * (Tools). Swallows hardware back presses (registered after the App-level
 * handler, so it runs first), blocks removal of the screen from the
 * navigation stack, and disables the iOS back-swipe gesture. Returns a
 * release function for unmount hygiene; in practice the guard holds until
 * the post-wipe restart tears the JS context down.
 */
export function blockNavigationDuringWipe(navigation: any): () => void {
    navigation.setOptions({ gestureEnabled: false });
    const backSubscription = BackHandler.addEventListener(
        'hardwareBackPress',
        () => true
    );
    const removeBeforeRemove = navigation.addListener(
        'beforeRemove',
        (e: any) => e.preventDefault()
    );
    return () => {
        backSubscription.remove();
        removeBeforeRemove();
    };
}

/**
 * Collects the per-note keys from the current note index (NOTES_KEY in the
 * keychain) and the legacy one (LEGACY_NOTES_KEY in EncryptedStorage, which
 * storageMigrationV2 copied the notes from under the same key names). A
 * failed or malformed read of one index does not drop the other.
 */
async function readNoteKeys(): Promise<string[]> {
    const noteKeys = new Set<string>();
    const indexes: Array<[string, () => Promise<string | false | null>]> = [
        [NOTES_KEY, () => Storage.getItem(NOTES_KEY)],
        [LEGACY_NOTES_KEY, () => EncryptedStorage.getItem(LEGACY_NOTES_KEY)]
    ];
    for (const [name, read] of indexes) {
        try {
            const json = await read();
            const keys = json ? JSON.parse(json) : null;
            if (Array.isArray(keys)) {
                for (const key of keys) {
                    if (typeof key === 'string' && key) noteKeys.add(key);
                }
            }
        } catch (e) {
            console.warn(`[ClearData] Error reading note index ${name}:`, e);
        }
    }
    return [...noteKeys];
}

/**
 * Clears a key from all possible locations:
 * - New Storage namespace (zeus:key)
 * - Old keychain (key) - both local and cloud
 * - Direct zeus: prefixed keychain entries
 */
async function clearKey(key: string) {
    const prefixedKey = `${KEY_PREFIX}${key}`;

    // Clear from new Storage (zeus: prefix) via Storage API
    try {
        await Storage.removeItem(key);
    } catch (e) {
        console.warn(`[ClearData] Error clearing Storage key ${key}:`, e);
    }

    // Clear zeus: prefixed key directly from keychain (local)
    try {
        await Keychain.resetInternetCredentials({ server: prefixedKey });
    } catch (e) {
        console.warn(
            `[ClearData] Error clearing prefixed keychain ${prefixedKey}:`,
            e
        );
    }

    // Clear zeus: prefixed key directly from keychain (cloud)
    try {
        await Keychain.resetInternetCredentials({
            server: prefixedKey,
            cloudSync: true
        });
    } catch (e) {
        console.warn(
            `[ClearData] Error clearing prefixed cloud keychain ${prefixedKey}:`,
            e
        );
    }

    // Clear from old keychain (no prefix, local)
    try {
        await Keychain.resetInternetCredentials({ server: key });
    } catch (e) {
        console.warn(`[ClearData] Error clearing local keychain ${key}:`, e);
    }

    // Clear from old keychain (no prefix, cloud)
    try {
        await Keychain.resetInternetCredentials({
            server: key,
            cloudSync: true
        });
    } catch (e) {
        console.warn(`[ClearData] Error clearing cloud keychain ${key}:`, e);
    }
}

/**
 * Deletes react-native-keychain's Android backing stores wholesale: the
 * Jetpack DataStore file (current versions) and the legacy shared-prefs XML
 * (older versions). This is the only way to remove orphaned entries that
 * config-driven clearing can never reach: keys from wallets deleted by older
 * builds and unenumerable hash-keyed dynamic entries. Android-only; on iOS
 * the keychain is system-managed with no file to delete (see
 * clearKeychainEntries).
 *
 * MUST run as the final step of a full wipe: react-native-keychain caches
 * the full preference map in memory, and any keychain write after this
 * deletion would re-persist that map, resurrecting the orphans. Storage's
 * write latch blocks the known writers until the post-wipe restart.
 */
async function clearKeychainBackingStore(): Promise<void> {
    if (Platform.OS !== 'android') return;
    const dirs = ReactNativeBlobUtil.fs.dirs;
    const appRoot = `${dirs.DocumentDir}/..`;
    const targets = [
        `${appRoot}/files/datastore/RN_KEYCHAIN.preferences_pb`,
        `${appRoot}/shared_prefs/RN_KEYCHAIN.xml`
    ];
    for (const path of targets) {
        try {
            if (await ReactNativeBlobUtil.fs.exists(path)) {
                await ReactNativeBlobUtil.fs.unlink(path);
                console.log(
                    '[ClearData] Keychain backing store deleted:',
                    path
                );
            }
        } catch (e) {
            console.warn(
                `[ClearData] Error deleting keychain backing store ${path}:`,
                e
            );
        }
    }
}

/**
 * Removes the value last shared with the NFC button. react-native-hce keeps
 * it in plaintext in shared_prefs/<package>.HCE_DATA.xml, and stopping the
 * broadcast only switches the card service off. Android-only, like the
 * library. The native module has no call that deletes the value, so switch
 * the service off and overwrite the value in the module's in-memory prefs,
 * then delete the file: the restart that follows a wipe kills the process
 * and can drop a queued prefs write, and a write that does land after the
 * delete only holds the blank value.
 */
export async function clearNfcTagData(): Promise<void> {
    if (Platform.OS !== 'android') return;
    const { Hce } = NativeModules;
    if (Hce) {
        try {
            if (await Hce.getContent()) {
                await Hce.setEnabled(false);
                await Hce.setContent({
                    type: 'text',
                    content: '',
                    writable: false
                });
            }
        } catch (e) {
            console.warn('[ClearData] Error clearing NFC tag content:', e);
        }
    }
    try {
        const prefsDir = `${ReactNativeBlobUtil.fs.dirs.DocumentDir}/../shared_prefs`;
        const files: string[] = await ReactNativeBlobUtil.fs.ls(prefsDir);
        for (const file of files) {
            if (file.endsWith('.HCE_DATA.xml')) {
                await ReactNativeBlobUtil.fs.unlink(`${prefsDir}/${file}`);
                console.log('[ClearData] NFC tag data deleted:', file);
            }
        }
    } catch (e) {
        console.warn('[ClearData] Error deleting NFC tag data:', e);
    }
}

/**
 * iOS counterpart of clearKeychainBackingStore: there is no backing file to
 * delete, so list every internet-password item the app still owns, in the
 * device-local and the iCloud partition, and delete each one. This reaches
 * entries no index names, such as the 'pos-<orderId>' records of Square
 * orders and hash-keyed 'lnurlpay:' entries. A failed listing or deletion is
 * logged and the sweep continues.
 */
async function clearKeychainEntries(): Promise<void> {
    if (Platform.OS !== 'ios') return;
    for (const cloudSync of [false, true]) {
        let servers: string[] = [];
        try {
            servers = await getInternetPasswordServers(cloudSync);
        } catch (e) {
            console.warn('[ClearData] Error listing keychain entries:', e);
        }
        for (const server of servers) {
            try {
                await removeRawItem(server, cloudSync);
            } catch (e) {
                console.warn(
                    `[ClearData] Error clearing keychain entry ${server}:`,
                    e
                );
            }
        }
    }
}

/**
 * Clears the per-order records PosStore writes: 'pos-<orderId>' (paid
 * invoice or txid, amounts, rate, preimage) and 'pos-invoice-<orderId>'
 * (unpaid invoice). The order ids come from the standalone and hidden order
 * lists, so this must run before step 3 clears those lists. Skipped on
 * Android, where step 8 deletes the keychain backing store wholesale.
 */
async function clearPosOrderRecords(): Promise<void> {
    if (Platform.OS === 'android') return;
    const orderIds = new Set<string>();
    const readList = async (key: string, toId: (entry: any) => any) => {
        try {
            const json = await Storage.getItem(key);
            const entries = json ? JSON.parse(json) : null;
            if (Array.isArray(entries)) {
                for (const entry of entries) {
                    const id = toId(entry);
                    if (typeof id === 'string' && id) orderIds.add(id);
                }
            }
        } catch (e) {
            console.warn(`[ClearData] Error reading POS orders ${key}:`, e);
        }
    };
    await readList(POS_STANDALONE_KEY, (order) => order?.id);
    await readList(POS_HIDDEN_KEY, (orderId) => orderId);

    for (const orderId of orderIds) {
        await clearKey(`pos-${orderId}`);
        await clearKey(`pos-invoice-${orderId}`);
    }
}

/**
 * Directory holding the CDK SQLite database files
 * iOS: Application Support; Android: files dir
 */
function cdkDatabaseDir(): string {
    const dirs = ReactNativeBlobUtil.fs.dirs;
    return Platform.OS === 'ios'
        ? `${dirs.LibraryDir}/Application Support`
        : `${dirs.DocumentDir}/../files`;
}

/**
 * Deletes every CDK SQLite database file (mints, proofs, transactions).
 *
 * CDK databases are per-wallet since v13.0.0 (e14d0e9ed):
 * `cashu_wallet_<sha256(mnemonic)[0..8]>.db`, alongside the pre-v13 shared
 * `cashu_wallet.db`. CDK opens SQLite with journal_mode=WAL
 * (cdk-sqlite common.rs), so `-wal`/`-shm` sidecars can hold proof data too.
 * Sweep everything with the prefix rather than reconstructing filenames,
 * which is impossible once the seed keys are gone. Full-wipe paths only:
 * this destroys every wallet's ecash state.
 */
export async function clearCDKDatabase(): Promise<void> {
    // Close any live CDK handles (and delete the currently tracked db)
    // before sweeping by filename, mirroring deleteCashuData's
    // dispose-then-unlink order: unlinking under an open handle succeeds on
    // POSIX but leaves the proof data reachable through the still-open
    // connection until restart. Best effort: the sweep below is strictly
    // broader (it catches every wallet's hashed db, not just the tracked
    // one) and must run regardless.
    try {
        if (CashuDevKit.isAvailable()) {
            await CashuDevKit.deleteWalletDatabase();
        }
    } catch (e) {
        console.warn('[ClearData] Error disposing CDK database handles:', e);
    }

    try {
        const dbDir = cdkDatabaseDir();
        const entries: string[] = await ReactNativeBlobUtil.fs.ls(dbDir);
        for (const entry of entries) {
            if (!entry.startsWith('cashu_wallet')) continue;
            try {
                await ReactNativeBlobUtil.fs.unlink(`${dbDir}/${entry}`);
                if (__DEV__) {
                    console.log(
                        '[ClearData] CDK database file deleted:',
                        entry
                    );
                }
            } catch (e) {
                console.warn(
                    `[ClearData] Error deleting CDK database file ${entry}:`,
                    e
                );
            }
        }
    } catch (e) {
        console.warn('[ClearData] Error sweeping CDK database files:', e);
    }
}

/**
 * Deletes a single wallet's per-wallet CDK database (plus WAL/SHM sidecars).
 *
 * The filename embeds sha256(cashu mnemonic) (CashuDevKitModule.kt/.swift),
 * reconstructed here from the node's stored `<nodeDir>-cashu-seed-phrase`,
 * so this must run BEFORE clearNodeKeychainData wipes that key. Node-dir
 * rules match clearNodeKeychainData: only embedded-lnd and ldk-node have an
 * unambiguous namespace; remote nodes share the 'lnd' default, so deleting
 * "their" database could destroy another wallet's proofs.
 *
 * Disposes the native CDK handles first, but only when the open database is
 * this wallet's - see the path-match guard below.
 */
export async function clearCDKDatabaseForNode(node: any): Promise<void> {
    if (!node) return;

    let nodeDir: string | null = null;
    if (node.implementation === 'embedded-lnd') {
        nodeDir = node.lndDir || 'lnd';
    } else if (node.implementation === 'ldk-node') {
        nodeDir = node.ldkNodeDir || 'ldk';
    }
    if (!nodeDir) return;

    try {
        const stored = await Storage.getItem(`${nodeDir}-cashu-seed-phrase`);
        if (!stored) return;

        // Stored as a JSON word array; the native modules hash the
        // space-joined mnemonic string
        let mnemonic: string;
        try {
            const parsed = JSON.parse(stored);
            mnemonic = Array.isArray(parsed)
                ? parsed.join(' ')
                : String(parsed);
        } catch {
            mnemonic = stored;
        }

        const hash = sha256StringToHex(mnemonic).slice(0, 16);
        const dbDir = cdkDatabaseDir();
        const dbFile = `cashu_wallet_${hash}.db`;

        // Close the live CDK handle before unlinking, same reason as
        // clearCDKDatabase: this runs for the ACTIVE wallet too
        // (WalletConfiguration.deleteNodeConfig stops LND/LDK first, neither
        // of which touches CDK), and a POSIX unlink under an open handle
        // leaves the proofs readable through that connection for the rest of
        // the session.
        //
        // closeWalletDatabase(dbFile) disposes the handles only if the
        // database the native module currently has open IS this one, with
        // the check and the teardown atomic under the native module's lock
        // (CashuDevKitModule.kt/.swift). An unconditional dispose here would
        // be a data-loss bug: deleteWalletDatabase() takes no argument and
        // unlinks whatever database is open, so deleting wallet B while A is
        // warm would destroy A's ecash. A JS-side getDatabasePath() check
        // has the same flaw one window narrower: a wallet switch landing
        // between the check and the dispose retargets the teardown at the
        // newly opened wallet's database. The native compare is on basename
        // because dbDir here is `${DocumentDir}/../files` on Android while
        // native tracks the resolved absolute filesDir, so full paths never
        // string-match. CDK holds one database open at a time and destroys
        // the outgoing wallet's handles on switch (initializeWallet), so a
        // non-match resolves false without touching anything: no connection
        // is open on this file and the plain unlink below is already safe.
        try {
            if (CashuDevKit.isAvailable()) {
                await CashuDevKit.closeWalletDatabase(dbFile);
            }
        } catch (e) {
            console.warn(
                '[ClearData] Error disposing CDK database handles for node:',
                e
            );
        }

        for (const suffix of ['', '-wal', '-shm']) {
            const path = `${dbDir}/${dbFile}${suffix}`;
            try {
                if (await ReactNativeBlobUtil.fs.exists(path)) {
                    await ReactNativeBlobUtil.fs.unlink(path);
                    if (__DEV__) {
                        console.log(
                            '[ClearData] CDK wallet database file deleted:',
                            path
                        );
                    }
                }
            } catch (e) {
                console.warn(
                    `[ClearData] Error deleting CDK wallet database ${path}:`,
                    e
                );
            }
        }
    } catch (e) {
        console.warn('[ClearData] Error clearing CDK database for node:', e);
    }
}

/**
 * Suffixes of every node-dir-namespaced Cashu storage key written by
 * CashuStore (`<nodeDir>-cashu-<suffix>`). Kept complete by the drift guard
 * in DataClearUtils.test.ts, which extracts the `-cashu-` literals from
 * stores/CashuStore.ts and fails when a new key is written but not cleared.
 */
export const CASHU_KEY_SUFFIXES = [
    'mintUrls',
    'selectedMintUrl',
    'selectedMintUrls',
    'multiMintSelectedUrls',
    'totalBalanceSats',
    'invoices',
    'payments',
    'received-tokens',
    'sent-tokens',
    'offline-pending-tokens',
    'offline-spent-tokens',
    'pending-melts',
    'seed-version',
    'seed-phrase',
    'seed',
    'original-seed-version',
    'v1-restore-done',
    'dismissedUpgradeThreshold',
    'randomizeMintSelection',
    'nostrMintBackupTimestamp'
];

/**
 * Clears Cashu data for a specific node directory
 */
async function clearCashuDataForNode(lndDir: string) {
    // Read the legacy pre-CDK mint list BEFORE clearing: the loop below
    // removes the mintUrls key this read depends on
    let legacyMintUrls: string[] = [];
    try {
        const mintUrlsJson = await Storage.getItem(`${lndDir}-cashu-mintUrls`);
        if (mintUrlsJson) {
            const parsed = JSON.parse(mintUrlsJson);
            if (Array.isArray(parsed)) {
                legacyMintUrls = parsed;
            }
        }
    } catch (e) {
        console.warn(
            `[ClearData] Error reading Cashu mint list for ${lndDir}:`,
            e
        );
    }

    // Clear app-level Cashu storage keys
    for (const suffix of CASHU_KEY_SUFFIXES) {
        await clearKey(`${lndDir}-cashu-${suffix}`);
    }

    // Clear per-mint wallet keys (legacy pre-CDK storage)
    try {
        for (const mintUrl of legacyMintUrls) {
            // walletId format: ${lndDir}==${mintUrl}
            const walletId = `${lndDir}==${mintUrl}`;
            const walletKeys = [
                `${walletId}-mintInfo`,
                `${walletId}-counter`,
                `${walletId}-proofs`,
                `${walletId}-balance`,
                `${walletId}-pubkey`
            ];
            for (const walletKey of walletKeys) {
                await clearKey(walletKey);
            }
        }
    } catch (e) {
        console.warn(
            `[ClearData] Error clearing Cashu mint keys for ${lndDir}:`,
            e
        );
    }
}

const NODE_DIR_DELETE_ATTEMPTS = 3;
const NODE_DIR_RETRY_DELAY_MS = 500;

/**
 * Stops and deletes a single node's data directory. Never throws - returns
 * whether the directory was removed so the caller can retry.
 */
async function deleteNodeDataDirectory(node: any): Promise<boolean> {
    const nodeDir =
        node.implementation === 'embedded-lnd'
            ? node.lndDir || 'lnd'
            : node.implementation === 'ldk-node'
            ? node.ldkNodeDir
            : undefined;
    if (nodeDir && !isValidNodeDir(nodeDir)) {
        // ZEUS never generates such a directory, so there is nothing of
        // this wallet's to delete. Report success: a retry cannot fix the
        // value, and deleting the path would reach outside the wallet.
        console.warn(
            '[ClearData] Skipping node data directory with invalid name:',
            nodeDir
        );
        return true;
    }
    try {
        if (node.implementation === 'embedded-lnd') {
            // deleteLndWallet stops LND before unlinking the directory
            return await deleteLndWallet(node.lndDir || 'lnd');
        }
        if (node.implementation === 'ldk-node' && node.ldkNodeDir) {
            // deleteLdkNodeWallet does not stop the node itself
            await stopLdkNode();
            await deleteLdkNodeWallet(node.ldkNodeDir);
        }
        // no on-disk directory for remote implementations
        return true;
    } catch (e) {
        console.warn('[ClearData] Error clearing node data directory:', e);
        return false;
    }
}

/**
 * Stops and deletes a single node's on-disk data directory, retrying on
 * failure. The likely cause of failure is a file handle still held by a node
 * that hasn't finished shutting down, which clears on its own after a moment.
 * Returns whether the directory was removed. Exported so single-wallet
 * deletion (WalletConfiguration.deleteNodeConfig) shares the wipe path's
 * retry behavior instead of assuming the first attempt succeeded.
 */
export async function deleteNodeDataDirectoryWithRetry(
    node: any
): Promise<boolean> {
    for (let attempt = 1; attempt <= NODE_DIR_DELETE_ATTEMPTS; attempt++) {
        if (await deleteNodeDataDirectory(node)) return true;

        if (attempt < NODE_DIR_DELETE_ATTEMPTS) {
            await sleep(NODE_DIR_RETRY_DELAY_MS);
        }
    }
    console.warn(
        `[ClearData] Gave up deleting node data directory after ${NODE_DIR_DELETE_ATTEMPTS} attempts`
    );
    return false;
}

/**
 * Clears the LNC pairing credentials for a given pairing phrase.
 * Keys are namespaced by sha256(pairingPhrase), so they can only be removed
 * when the phrase is known (it lives in the node config).
 */
async function clearLncCredentials(pairingPhrase: string) {
    // Before clearing: a store still attached to a native LNC client must
    // not write the entries back once they are gone
    forgetCredentials(pairingPhrase);
    const baseKey = `${LNC_STORAGE_KEY}:${lncHash(pairingPhrase)}`;
    for (const key of [baseKey, `${baseKey}:host`]) {
        await clearKey(key);
        // Builds up to v0.9.4 kept these in EncryptedStorage, and the
        // storage migration copied them to the keychain without removing
        // the originals. Read first: on iOS removeItem rejects when the
        // item does not exist.
        try {
            if ((await EncryptedStorage.getItem(key)) !== null) {
                await EncryptedStorage.removeItem(key);
            }
        } catch (e) {
            console.warn(
                `[ClearData] Error clearing legacy LNC entry ${key}:`,
                e
            );
        }
    }
}

/**
 * Clears all node-namespaced keychain material for a single node config:
 * - Cashu keys, which are namespaced by getNodeDir() (lndDir for embedded
 *   LND, ldkNodeDir for LDK Node) - CashuStore.getNodeDir
 * - LNC pairing credentials, namespaced by sha256(pairingPhrase)
 * - the swap rescue key, when it is this wallet's LDK Node mnemonic
 * - the legacy '<pubkey>-extended-private-keys' xprv cache (KEY-006), and
 *   the 'undefined-extended-private-keys' it was filed under without a pubkey
 *
 * Exported so both clearAllData() and single-wallet deletion
 * (WalletConfiguration.deleteNodeConfig) clear the same set of keys.
 */
export async function clearNodeKeychainData(
    node: any,
    opts?: { skipXprvPurge?: boolean; keepLncCredentials?: boolean }
): Promise<void> {
    if (!node) return;
    // Cashu only runs on embedded-lnd and ldk-node. Mirror getNodeDir(),
    // including its defaults for legacy configs that predate explicit node
    // dirs. A remote config can carry any lndDir / ldkNodeDir (an import file
    // chooses them), so it must never clear the namespace of the embedded
    // wallet that owns that dir.
    if (node.implementation === 'embedded-lnd') {
        await clearCashuDataForNode(node.lndDir || 'lnd');
    }
    if (node.implementation === 'ldk-node') {
        await clearCashuDataForNode(node.ldkNodeDir || 'ldk');
    }
    // v13.0.0 to v13.1.3 stored an LDK Node wallet's mnemonic as the
    // app-wide swap rescue key; it must not outlive the wallet.
    // Every keychain copy is removed, including the iCloud and unprefixed
    // ones, and such a copy is removed even when the local key differs.
    if (node.ldkMnemonic) {
        try {
            await retireWalletSeedRescueKeyCopies([node]);
        } catch (e) {
            console.warn('[ClearData] Error checking swap rescue key:', e);
        }
    }
    // LNC credentials are stored per pairing phrase, so configs copied by
    // Duplicate Wallet, config import or legacy restore share one entry.
    // The caller sets keepLncCredentials while such a config remains.
    if (node.pairingPhrase && !opts?.keepLncCredentials) {
        await clearLncCredentials(node.pairingPhrase);
    }
    // Builds between Jan 2025 (ba70ce58f) and the removal in this PR
    // cached ypriv/zpriv under '<pubkey>-extended-private-keys'. The node
    // pubkey is not stored in the config, so re-derive it from the aezeed
    // (entropy -> BIP32 master -> m/1017'/coinType'/6'/0/0, lnd's node
    // identity key). Derivation failure means a non-default aezeed
    // passphrase; those wallets never had the cache written, because the
    // export screen's decryption failed the same way before its write.
    // Belt and braces: NodeInfoStore also purges the cache at connect
    // time using the runtime nodeId, which is passphrase-independent.
    //
    // Those builds read the pubkey off NodeInfoStore without checking that
    // node info had loaded, so an export made while LND was still starting,
    // or had failed to start, was cached under the literal
    // 'undefined-extended-private-keys'. No pubkey leads to that entry and no
    // build reads it any more, so it goes with any embedded wallet. Not
    // subject to skipXprvPurge: there is no scrypt to skip.
    if (node.implementation === 'embedded-lnd') {
        await clearKey('undefined-extended-private-keys');
    }
    if (
        !opts?.skipXprvPurge &&
        node.implementation === 'embedded-lnd' &&
        Array.isArray(node.seedPhrase) &&
        node.seedPhrase.length > 0
    ) {
        try {
            // Coin type 1 for every non-mainnet network: testnet, signet
            // (mutinynet), and regtest share HDCoinType 1. Matches the
            // `(network || 'mainnet').toLowerCase() !== 'mainnet'` rule
            // WalletConfiguration uses for the same field.
            const nodeId = await deriveEmbeddedNodeId(
                node.seedPhrase,
                String(node.embeddedLndNetwork || 'mainnet').toLowerCase() !==
                    'mainnet'
            );
            if (nodeId) {
                await clearKey(`${nodeId}-extended-private-keys`);
            }
        } catch (e) {
            console.warn('[ClearData] Error purging xprv cache for node:', e);
        }
    }
}

// Wallet and contact pictures picked from the photo library
// (photo_<timestamp>.png, SetWalletPicture and AddContact) and the
// pictures and banners downloaded for Nostr contacts (ContactUtils). They
// are loose files in the documents directory, and only a wallet config or
// contact record points to them.
const PICTURE_FILE_NAME = /^(photo_\d+|nostrContact(Photo|Banner)_.+)\.png$/;

/**
 * Deletes every wallet and contact picture in the documents directory. The
 * sweep goes by file name rather than by the configs and contacts that
 * point to them, so pictures nothing points to any more (a replaced
 * picture, a deleted wallet or contact, a Nostr profile that was only
 * opened) are removed too. Full-wipe path only.
 */
async function clearPictureFiles(): Promise<void> {
    try {
        const dir = ReactNativeBlobUtil.fs.dirs.DocumentDir;
        const entries: string[] = await ReactNativeBlobUtil.fs.ls(dir);
        for (const entry of entries) {
            if (!PICTURE_FILE_NAME.test(entry)) continue;
            try {
                await ReactNativeBlobUtil.fs.unlink(`${dir}/${entry}`);
            } catch (e) {
                console.warn(`[ClearData] Error deleting picture ${entry}:`, e);
            }
        }
    } catch (e) {
        console.warn('[ClearData] Error clearing picture files:', e);
    }
}

/**
 * Stops and deletes the on-disk node data directories (channel state, wallet
 * db) for every configured node. clearKey/clearCashuDataForNode only touch
 * keychain and Cashu storage; the LND/LDK node directories must be unlinked
 * separately or seed-bearing wallet state survives a "wipe".
 *
 * Deletion is retried: the likely cause of failure is a file handle still
 * held by a node that hasn't finished shutting down, which clears on its own
 * after a moment. A directory we still can't remove is logged and skipped -
 * it never aborts the wipe and never reaches the UI. This runs on the duress
 * path, where stopping mid-wipe would strand the user with the remaining
 * steps (keychain, settings blob, pins) unwiped, and where showing an error
 * would disclose the duress mechanism to a coercer.
 */
async function clearNodeDataDirectories(settings: any): Promise<void> {
    if (!settings?.nodes || !Array.isArray(settings.nodes)) return;

    for (const node of settings.nodes) {
        await deleteNodeDataDirectoryWithRetry(node);
    }
}

// Wallet directories are named with uuidv4() (WalletCreationUtils,
// WalletConfiguration, SeedRecovery); older embedded LND wallets used 'lnd'
const NODE_DIR_NAME_REGEX =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Paths only LND creates inside its data directory
const LND_DIR_MARKERS = [
    'lnd.conf',
    'tls.cert',
    'tls.key',
    'data/chain',
    'data/graph',
    'logs/bitcoin'
];

async function hasLndMarker(dir: string): Promise<boolean> {
    for (const marker of LND_DIR_MARKERS) {
        if (await ReactNativeBlobUtil.fs.exists(`${dir}/${marker}`)) {
            return true;
        }
    }
    return false;
}

/**
 * Deletes LND and LDK Node data directories found on disk whose config is
 * no longer in settings.nodes, which clearNodeDataDirectories cannot reach.
 * Directories are left behind when a single-wallet deletion removes the
 * config but the directory removal fails and the user skips the retry, when
 * the app is killed between those two steps, and by Android builds before
 * v13.2.0, whose native delete removed nothing. Only directories named the
 * way ZEUS names wallet directories and holding LND files are deleted, plus
 * the entries of the ldk-node base directory. Directories of configured
 * nodes were already handled by clearNodeDataDirectories and are skipped so
 * a directory that failed there is not retried a second time.
 */
async function clearOrphanedNodeDataDirectories(settings: any): Promise<void> {
    const nodes: any[] = Array.isArray(settings?.nodes) ? settings.nodes : [];
    const configuredLndDirs = new Set(
        nodes
            .filter((node) => node?.implementation === 'embedded-lnd')
            .map((node) => node.lndDir || 'lnd')
    );
    const configuredLdkDirs = new Set(
        nodes
            .filter((node) => node?.implementation === 'ldk-node')
            .map((node) => node.ldkNodeDir)
    );

    // LND directories sit next to the CDK databases: Application Support on
    // iOS, the files dir on Android
    try {
        const baseDir = cdkDatabaseDir();
        const lndDirs: string[] = [];
        // Legacy Android wallets ran LND in the files dir root, which
        // deleteLndDirectory addresses as 'lnd'
        if (Platform.OS === 'android' && (await hasLndMarker(baseDir))) {
            lndDirs.push('lnd');
        }
        const entries: string[] = await ReactNativeBlobUtil.fs.ls(baseDir);
        for (const entry of entries) {
            const isNodeDirName =
                NODE_DIR_NAME_REGEX.test(entry) ||
                (Platform.OS === 'ios' && entry === 'lnd');
            if (!isNodeDirName) continue;
            if (await hasLndMarker(`${baseDir}/${entry}`)) {
                lndDirs.push(entry);
            }
        }
        for (const lndDir of lndDirs) {
            if (configuredLndDirs.has(lndDir)) continue;
            await deleteNodeDataDirectoryWithRetry({
                implementation: 'embedded-lnd',
                lndDir
            });
        }
    } catch (e) {
        console.warn('[ClearData] Error sweeping LND directories:', e);
    }

    // Every LDK Node wallet has a subdirectory of the ldk-node base directory
    try {
        const ldkBaseDir = getLdkNodeBaseDirectory();
        if (await ReactNativeBlobUtil.fs.exists(ldkBaseDir)) {
            const entries: string[] = await ReactNativeBlobUtil.fs.ls(
                ldkBaseDir
            );
            for (const ldkNodeDir of entries) {
                if (configuredLdkDirs.has(ldkNodeDir)) continue;
                await deleteNodeDataDirectoryWithRetry({
                    implementation: 'ldk-node',
                    ldkNodeDir
                });
            }
        }
    } catch (e) {
        console.warn('[ClearData] Error sweeping LDK Node directories:', e);
    }
}

/**
 * Deletes the unencrypted channel database exports ("Export Channels to
 * other device") that ZEUS wrote to the public Downloads folder on Android.
 * They sit outside the app sandbox, so removing the node data directories
 * does not touch them. Only run on a full wipe: until then the export may be
 * the only copy of the wallet's channels. Best effort, like the rescue key
 * purge: a renamed or moved copy, or one written by a previous install of
 * the app, is not ours to delete under scoped storage.
 */
export async function purgeChannelDbExports(): Promise<void> {
    if (Platform.OS !== 'android') return;
    try {
        const entries = await RNFS.readDir(RNFS.DownloadDirectoryPath);
        for (const entry of entries) {
            if (!entry.isFile() || !CHANNEL_DB_EXPORT_REGEX.test(entry.name))
                continue;
            try {
                await RNFS.unlink(entry.path);
            } catch (e) {
                console.warn(
                    '[ClearData] Error deleting channel database export:',
                    e
                );
            }
        }
    } catch (e) {
        console.warn('[ClearData] Error listing Downloads:', e);
    }
}

/**
 * Clears all app data including:
 * - Storage (new zeus: namespace)
 * - Old keychain entries (local and cloud)
 * - AsyncStorage
 * - EncryptedStorage
 * - Dynamic keys (notes, POS orders, Cashu, LNC)
 * - CDK SQLite database (Cashu wallet state)
 * - LND/LDK on-disk node data directories (channel + wallet state)
 * - Channel database copies staged in app cache
 * - Wallet and contact picture files
 * - HTTP cookies
 * - Delivered system notifications
 *
 * After clearing, the app should be restarted.
 */
export async function clearAllData(): Promise<void> {
    console.log('[ClearData] Starting to clear all data...');

    // 0. Block all Storage writes for the rest of this JS context. The app
    // keeps running until the post-wipe restart lands, and an async writer
    // (biometry check, push token, connection events) calling
    // updateSettings would re-persist the full in-memory settings blob,
    // resurrecting every wallet config after the wipe. Observed on-device:
    // the settings write landed ~20ms after the wipe finished.
    Storage.blockWrites();

    // 0b. Record the wipe before anything is cleared, so that a launch after
    // the process ends mid-wipe finishes it (see isWipePending)
    wipeRunning = true;
    await markWipePending();

    // 0c. Delete anything the node-config export/import flows left staged in
    // cache. A kill between staging the plaintext node list and unlinking it
    // leaves every seed phrase sitting there in the clear, and nothing below
    // touches app cache. A duress wipe that spares seed material is not a
    // wipe.
    //
    // Right after the wipe is recorded, because this is the step the wipe is
    // least able to afford losing and the cheapest to run: a handful of
    // exists/unlink calls on app-private cache, needing no settings, keychain
    // or node state. The steps below take seconds on a device (a
    // seed-derived node id per embedded wallet on iOS, then up to three
    // 500ms retries per node shutdown), and every one of those seconds is a
    // window in which a force-stop, which the duress wipe should be expected
    // to race, leaves the plaintext behind.
    await purgeNodeConfigStagingFiles();

    // 1. First, try to get settings to find node-specific data
    let settings: any = null;
    try {
        const settingsJson = await Storage.getItem(STORAGE_KEY);
        if (settingsJson) {
            settings = JSON.parse(settingsJson);
        }
    } catch (e) {
        console.warn('[ClearData] Could not read settings:', e);
    }

    // 1b. Read the per-note keys now: step 3 deletes both note indexes
    // before step 4 clears the notes they list
    const noteKeys = await readNoteKeys();

    // 2. Clear node-namespaced keychain material (Cashu keys for both LND and
    // LDK node dirs, plus LNC pairing credentials) for every known node.
    if (settings?.nodes && Array.isArray(settings.nodes)) {
        for (const node of settings.nodes) {
            // Skip the scrypt-heavy xprv re-derivation on Android: the
            // backing-store deletion in step 8 removes every keychain entry
            // wholesale, and this path runs on the duress wipe, where added
            // seconds per embedded wallet matter. iOS has no backing store
            // to delete, so it must pay for the derivation here.
            // Own try/catch: a stored config whose values cannot be turned
            // into key names (e.g. an imported lndDir that is not a string)
            // must not stop the wipe before the settings blob is cleared
            try {
                await clearNodeKeychainData(node, {
                    skipXprvPurge: Platform.OS === 'android'
                });
            } catch (e) {
                console.warn('[ClearData] Error clearing node keys:', e);
            }
        }
    }
    // Also try common node-dir defaults (getNodeDir falls back to 'lnd' / 'ldk')
    await clearCashuDataForNode('lnd');
    await clearCashuDataForNode('ldk');
    await clearCashuDataForNode('');

    // 2b. Clear CDK SQLite database (contains mints, proofs, transactions)
    await clearCDKDatabase();

    // 2b2. Stop Tor and delete its data directories. Their guard and
    // consensus state shows Tor was used. Waiting for the daemon to stop can
    // take up to TOR_STOP_TIMEOUT_MS, and the settings blob with every seed
    // is only deleted in step 3, so this is awaited after step 8.
    const torDataCleared = clearTorData().catch((e) =>
        console.warn('[ClearData] Error clearing Tor data:', e)
    );

    // 2c. Stop and delete the on-disk LND/LDK node data directories. These
    // hold channel + wallet state and are not covered by the keychain/Cashu
    // clears above, so they must be unlinked explicitly.
    await clearNodeDataDirectories(settings);
    await clearOrphanedNodeDataDirectories(settings);
    // Channel database exports saved to public Downloads (Android).
    await purgeChannelDbExports();

    // 2d. Delete any plaintext rescue-key exports. Legacy files live outside
    // the app sandbox (public Downloads on Android, Files-visible Documents
    // on iOS); the save-dialog staging copy lives in app cache, which
    // nothing else in this flow touches either. Same argument for hoisting
    // as the node-config sweep in 0c, if this is ever revisited.
    await purgeLegacyRescueKeyFiles();
    await unlinkRescueKeyStagingFile();

    // 2e. Clear the per-order POS records while the order lists that name
    // them still exist (step 3 clears the lists)
    await clearPosOrderRecords();

    // 2f. Delete legacy export artifacts older builds wrote to shared
    // storage (activity CSVs and credential-bearing wallet config backups).
    // These live outside the app-private keys cleared below, so they must
    // be unlinked explicitly. Unlike the startup migration, the wipe also
    // sweeps Android Downloads (CSVs and config backups) and the
    // share-staging cache dir: a panic/duress wipe should not leave a
    // transaction history or wallet config behind.
    await purgeLegacyActivityCsvExports();
    await purgeCsvShareStaging();
    await purgeLegacyNodeConfigExports();

    // 2g. Delete wallet and contact pictures. They sit in the documents
    // directory, which is included in device backups.
    await clearPictureFiles();

    // 2h. Delete channel database copies that the channel import, export and
    // Olympus flows staged in app cache, outside the node directories
    // deleted in 2c.
    await purgeChannelDbStagingFiles();

    // 2i. Delete any exported channel backups still in the export staging
    // dir, plus the zips older builds left in the Files-visible iOS
    // Documents directory. A panic/duress wipe must not leave a channel
    // database - which names every peer and balance - sitting on the device.
    await purgeChannelExportStaging();
    await purgeLegacyChannelExports();

    // 3. Clear all known storage keys. The legacy settings blob goes first:
    // getSettings() loads it whenever the keychain blob is missing, and it
    // can predate a PIN set up since the storage migration, so it must not
    // outlive the keychain blob. Own try/catch: on iOS removeItem rejects
    // when the key is absent.
    try {
        await EncryptedStorage.removeItem('zeus-settings');
    } catch (e) {
        console.warn('[ClearData] Error clearing legacy settings:', e);
    }
    console.log('[ClearData] Clearing known storage keys...');
    for (const key of STORAGE_KEYS) {
        await clearKey(key);
    }

    // 4. Clear notes (dynamic keys)
    try {
        for (const noteKey of noteKeys) {
            await clearKey(noteKey);
        }
    } catch (e) {
        console.warn('[ClearData] Error clearing notes:', e);
    }

    // 5. Clear AsyncStorage (includes install UUID)
    try {
        await AsyncStorage.clear();
        console.log('[ClearData] AsyncStorage cleared');
    } catch (e) {
        console.warn('[ClearData] Error clearing AsyncStorage:', e);
    }

    // 6. Clear EncryptedStorage (migration flags, etc.)
    try {
        await EncryptedStorage.clear();
        // clear() also removed the pending-wipe record, and steps 7 and 8
        // are still to run
        await markWipePending();
        MigrationUtils.clearConfirmedFlags();
        console.log('[ClearData] EncryptedStorage cleared');
    } catch (e) {
        console.warn('[ClearData] Error clearing EncryptedStorage:', e);
    }

    // 6b. Clear the HTTP cookie store shared by every request the app makes,
    // so hosts contacted before the wipe cannot recognize the install after
    // it. Not awaited: Android without a WebView never calls back.
    try {
        Networking.clearCookies(() => {});
    } catch (e) {
        console.warn('[ClearData] Error clearing cookies:', e);
    }

    // 6c. Remove delivered notifications (NWC payments and invoices, ZEUS Pay
    // receipts). The OS keeps them, with amounts and app names, after the
    // app's own data is gone.
    try {
        Notifications.removeAllDeliveredNotifications();
    } catch (e) {
        console.warn('[ClearData] Error removing notifications:', e);
    }

    // 6d. Remove the value last shared over NFC (Android)
    await clearNfcTagData();

    // 7. Clear any remaining keychain items with common prefixes
    const additionalKeys = [
        'zeus-settings',
        'zeus-settings-v2',
        'settings',
        'lnc-rn'
    ];
    for (const key of additionalKeys) {
        await clearKey(key);
    }

    // 8. Delete whatever is left in the keychain wholesale, killing the
    // orphaned entries no config-driven clear can reach: by enumeration on
    // iOS, by deleting the backing stores on Android. Keep this the LAST
    // clearing action (see clearKeychainBackingStore).
    await clearKeychainEntries();
    await clearKeychainBackingStore();

    // 9. Finish 2b2 while the wipe is still recorded as pending. It writes
    // nothing to the keychain, so it can end after step 8.
    await torDataCleared;

    try {
        await EncryptedStorage.removeItem(WIPE_PENDING_KEY);
    } catch (e) {
        console.warn('[ClearData] Error clearing the pending wipe record:', e);
    }
    wipeRunning = false;

    console.log('[ClearData] All data cleared successfully');
}
