import { Platform } from 'react-native';
import * as Keychain from 'react-native-keychain';
import EncryptedStorage from 'react-native-encrypted-storage';
import Storage, { KEY_PREFIX, getRawItem } from '../storage';

import { CURRENCY_CODES_KEY, STORAGE_KEY, Node } from '../stores/SettingsStore';
import { CONTACTS_KEY } from '../stores/ContactStore';
import { NOTES_KEY } from '../stores/NotesStore';
import {
    LAST_CHANNEL_BACKUP_STATUS,
    LAST_CHANNEL_BACKUP_TIME
} from '../stores/ChannelBackupStore';
import {
    ADDRESS_ACTIVATED_STRING,
    HASHES_STORAGE_STRING
} from '../stores/LightningAddressStore';
import { POS_HIDDEN_KEY, POS_STANDALONE_KEY } from '../stores/PosStore';
import { CATEGORY_KEY, PRODUCT_KEY } from '../stores/InventoryStore';
import { UNIT_KEY } from '../stores/UnitsStore';
import { HIDDEN_ACCOUNTS_KEY } from '../stores/UTXOsStore';
import { ACTIVITY_FILTERS_KEY } from '../stores/ActivityStore';
import { IS_BACKED_UP_KEY } from '../utils/MigrationUtils';
import { LSPS_ORDERS_KEY } from '../stores/LSPStore';
import {
    SWAPS_KEY,
    REVERSE_SWAPS_KEY,
    SWAPS_RESCUE_KEY,
    SWAPS_LAST_USED_KEY
} from '../utils/SwapUtils';
import { iCloudCopyKey } from './KeychainPurgeUtils';

// Legacy storage key used before v0.10.0
const LEGACY_STORAGE_KEY = 'zeus-settings';
const SETTINGS_KEYS = [STORAGE_KEY, LEGACY_STORAGE_KEY];

// Whether a settings payload lists at least one wallet. Unparseable
// payloads count as none, so they never hide another copy.
const hasNodes = (data: string): boolean => {
    try {
        const nodes = JSON.parse(data)?.nodes;
        return Array.isArray(nodes) && nodes.length > 0;
    } catch {
        return false;
    }
};

export interface RecoveryResult {
    key: string;
    source:
        | 'current'
        | 'prefixed-cloud'
        | 'unprefixed-local'
        | 'unprefixed-cloud'
        | 'encrypted-storage';
    data: string;
    description: string;
}

export interface RecoveryScanResult {
    settingsFound: RecoveryResult[];
    otherDataFound: RecoveryResult[];
    /**
     * Legacy copies of a key that current storage can read, whose data differs
     * from the live value. The app may have rewritten a key after losing it
     * (a new swaps rescue key, an emptied swap list), leaving the only copy of
     * the old data here. For the user to review; restoreOtherData must never
     * be handed these automatically, since that would overwrite live data.
     */
    divergentDataFound: RecoveryResult[];
    hasCurrentSettings: boolean;
    error?: string;
}

// Keys to scan for recovery
const CRITICAL_KEYS = [
    { key: STORAGE_KEY, description: 'Wallet Configurations' },
    { key: LEGACY_STORAGE_KEY, description: 'Legacy Wallet Configurations' },
    // Synchronizable legacy settings the keychain purge moved out of iCloud
    // because the live settings do not cover them
    {
        key: iCloudCopyKey(STORAGE_KEY),
        description: 'Wallet Configurations moved from iCloud Keychain'
    },
    {
        key: iCloudCopyKey(LEGACY_STORAGE_KEY),
        description: 'Legacy Wallet Configurations moved from iCloud Keychain'
    }
];

// The legacy prefixed-cloud copy is usually a snapshot from the day the desync
// migration ran (it never deletes it), and these lists change in normal use.
// So a legacy list is worth reviewing only when it holds an entry the live
// list lacks: an older snapshot of the same entries is noise. A copy that
// doesn't parse is reported, since it can't be checked.
const hasEntryMissingFromLive =
    (idOf: (entry: any) => unknown) =>
    (legacy: string, live: string): boolean => {
        let legacyList: unknown;
        try {
            legacyList = JSON.parse(legacy);
        } catch (e) {
            return true;
        }
        if (!Array.isArray(legacyList)) return true;

        let liveIds = new Set<unknown>();
        try {
            const liveList = JSON.parse(live);
            if (Array.isArray(liveList)) liveIds = new Set(liveList.map(idOf));
        } catch (e) {
            // An unreadable live value holds nothing to match against.
        }
        return legacyList.some((entry) => {
            const id = idOf(entry);
            return id === undefined || !liveIds.has(id);
        });
    };
const anyDifference = (legacy: string, live: string) => legacy !== live;
const byId = (entry: any) => entry?.id;
// LSPS orders are stored as an array of JSON strings.
const lspsOrderId = (entry: any) => {
    try {
        const stored = typeof entry === 'string' ? JSON.parse(entry) : entry;
        return stored?.order?.order_id || stored?.order?.result?.order_id;
    } catch (e) {
        return undefined;
    }
};

// reviewDivergence: when current storage can read the key, decides whether a
// legacy copy is still worth showing the user (divergentDataFound). Only for
// keys whose old data can matter after the app rewrote them; keys that change
// in normal use (backup time, units, filters, ...) have none. Notes are left
// out: NOTES_KEY only indexes the note keys, and the scan doesn't read bodies.
const OTHER_KEYS: Array<{
    key: string;
    description: string;
    reviewDivergence?: (legacy: string, live: string) => boolean;
}> = [
    {
        key: CONTACTS_KEY,
        description: 'Contacts',
        // Contacts saved before 01656c594 only have `id` (see Contact.getContactId).
        reviewDivergence: hasEntryMissingFromLive(
            (entry) => entry?.contactId || entry?.id
        )
    },
    { key: NOTES_KEY, description: 'Notes' },
    { key: LAST_CHANNEL_BACKUP_STATUS, description: 'Channel Backup Status' },
    { key: LAST_CHANNEL_BACKUP_TIME, description: 'Channel Backup Time' },
    { key: ADDRESS_ACTIVATED_STRING, description: 'Lightning Address Status' },
    { key: HASHES_STORAGE_STRING, description: 'Lightning Address Hashes' },
    { key: POS_HIDDEN_KEY, description: 'POS Hidden Key' },
    { key: POS_STANDALONE_KEY, description: 'POS Standalone Key' },
    {
        key: CATEGORY_KEY,
        description: 'POS Categories',
        reviewDivergence: hasEntryMissingFromLive(byId)
    },
    {
        key: PRODUCT_KEY,
        description: 'POS Products',
        reviewDivergence: hasEntryMissingFromLive(byId)
    },
    { key: UNIT_KEY, description: 'Unit Preferences' },
    { key: HIDDEN_ACCOUNTS_KEY, description: 'Hidden Accounts' },
    { key: CURRENCY_CODES_KEY, description: 'Currency Codes' },
    { key: ACTIVITY_FILTERS_KEY, description: 'Activity Filters' },
    { key: IS_BACKED_UP_KEY, description: 'Backup Status' },
    {
        key: LSPS_ORDERS_KEY,
        description: 'LSP Orders',
        reviewDivergence: hasEntryMissingFromLive(lspsOrderId)
    },
    {
        key: SWAPS_KEY,
        description: 'Swaps',
        reviewDivergence: hasEntryMissingFromLive(byId)
    },
    {
        key: REVERSE_SWAPS_KEY,
        description: 'Reverse Swaps',
        reviewDivergence: hasEntryMissingFromLive(byId)
    },
    {
        key: SWAPS_RESCUE_KEY,
        description: 'Swap Rescue Data',
        reviewDivergence: anyDifference
    },
    { key: SWAPS_LAST_USED_KEY, description: 'Last Used Swap Provider' }
];

class KeychainRecoveryUtils {
    /**
     * Attempts to read from current Storage (zeus: prefix, local only)
     */
    private async readFromCurrentStorage(key: string): Promise<string | null> {
        try {
            const data = await Storage.getItem(key);
            return data || null;
        } catch (e) {
            console.warn(`[Recovery] Error reading current storage ${key}:`, e);
            return null;
        }
    }

    /**
     * Attempts to read zeus:-prefixed data from the synchronizable (iCloud)
     * partition. All zeus:* data lived there while the react-native-keychain
     * cloudSync bug was active (oblador/react-native-keychain#800); with the
     * patched library, current Storage reads the device-local partition only,
     * so an install whose desync migration has not completed holds its data
     * exclusively here.
     */
    private async readFromPrefixedCloud(key: string): Promise<string | null> {
        if (Platform.OS !== 'ios') return null;

        try {
            return await getRawItem(`${KEY_PREFIX}${key}`, true);
        } catch (e) {
            console.warn(`[Recovery] Error reading prefixed cloud ${key}:`, e);
            return null;
        }
    }

    /**
     * Attempts to read from old keychain without prefix (local)
     */
    private async readFromUnprefixedLocal(key: string): Promise<string | null> {
        try {
            const creds = await Keychain.getInternetCredentials(key);
            if (creds && creds.password) {
                return creds.password;
            }
            return null;
        } catch (e) {
            console.warn(
                `[Recovery] Error reading unprefixed local ${key}:`,
                e
            );
            return null;
        }
    }

    /**
     * Attempts to read from old keychain without prefix (cloud/iCloud)
     */
    private async readFromUnprefixedCloud(key: string): Promise<string | null> {
        if (Platform.OS !== 'ios') return null;

        try {
            const creds = await Keychain.getInternetCredentials(key, {
                cloudSync: true
            });
            if (creds && creds.password) {
                return creds.password;
            }
            return null;
        } catch (e) {
            console.warn(
                `[Recovery] Error reading unprefixed cloud ${key}:`,
                e
            );
            return null;
        }
    }

    /**
     * Attempts to read from EncryptedStorage (legacy storage before keychain)
     */
    private async readFromEncryptedStorage(
        key: string
    ): Promise<string | null> {
        try {
            const data = await EncryptedStorage.getItem(key);
            return data || null;
        } catch (e) {
            console.warn(
                `[Recovery] Error reading encrypted storage ${key}:`,
                e
            );
            return null;
        }
    }

    /**
     * Configuration for storage sources to scan
     */
    private getStorageSources(): Array<{
        source: RecoveryResult['source'];
        reader: (key: string) => Promise<string | null>;
    }> {
        return [
            {
                source: 'current',
                reader: (key) => this.readFromCurrentStorage(key)
            },
            {
                source: 'prefixed-cloud',
                reader: (key) => this.readFromPrefixedCloud(key)
            },
            {
                source: 'unprefixed-local',
                reader: (key) => this.readFromUnprefixedLocal(key)
            },
            {
                source: 'unprefixed-cloud',
                reader: (key) => this.readFromUnprefixedCloud(key)
            },
            {
                source: 'encrypted-storage',
                reader: (key) => this.readFromEncryptedStorage(key)
            }
        ];
    }

    /**
     * Scans a single key across all storage locations
     */
    private async scanKey(
        key: string,
        description: string,
        includeShadowedCloud = false
    ): Promise<RecoveryResult[]> {
        const results: RecoveryResult[] = [];
        const sources = this.getStorageSources();

        for (const { source, reader } of sources) {
            // The prefixed-cloud copy is only meaningful when the current
            // read misses (i.e. the desync migration never completed). After
            // a completed desync the local copy is the fresher of the two,
            // and offering the stale synchronizable copy as a restore source
            // would invite overwriting live data with it. Current settings
            // with no wallets do not count: ZEUS writes that blob at
            // startup, so a user whose wallets vanished always has
            // one, and the cloud copy may be the only place left that holds
            // their wallets.
            //
            // includeShadowedCloud reads it anyway so the caller can compare it
            // with the live value instead of offering it as a restore source.
            if (
                source === 'prefixed-cloud' &&
                !includeShadowedCloud &&
                results.some(
                    (r) =>
                        r.source === 'current' &&
                        !(SETTINGS_KEYS.includes(key) && !hasNodes(r.data))
                )
            ) {
                continue;
            }

            const data = await reader(key);
            if (data) {
                results.push({ key, source, data, description });
            }
        }

        return results;
    }

    /**
     * Performs a full scan of all storage locations for recoverable data
     */
    public async scanForRecoverableData(): Promise<RecoveryScanResult> {
        console.log('[Recovery] Starting scan for recoverable data...');

        const result: RecoveryScanResult = {
            settingsFound: [],
            otherDataFound: [],
            divergentDataFound: [],
            hasCurrentSettings: false
        };

        try {
            // Scan critical keys (settings)
            for (const { key, description } of CRITICAL_KEYS) {
                const keyResults = await this.scanKey(key, description);
                result.settingsFound.push(...keyResults);
            }

            // Check if current settings exist
            result.hasCurrentSettings = result.settingsFound.some(
                (r) => r.source === 'current' && r.key === STORAGE_KEY
            );

            // Scan other data keys
            for (const { key, description, reviewDivergence } of OTHER_KEYS) {
                const keyResults = await this.scanKey(
                    key,
                    description,
                    !!reviewDivergence
                );
                // A key current storage can read is live, not orphaned, so
                // none of its copies are restore candidates. For the keys
                // that opt in, a legacy copy that reviewDivergence accepts is
                // still reported, for review only: the app rewrites some keys
                // after losing them, and the old data may exist nowhere else.
                // One entry per distinct value, from the highest-ranked source
                // holding it.
                const live = keyResults.find((r) => r.source === 'current');
                if (live) {
                    if (!reviewDivergence) continue;
                    const seen = new Set<string>([live.data]);
                    const legacy = keyResults
                        .filter((r) => r.source !== 'current')
                        .sort(
                            (a, b) =>
                                KeychainRecoveryUtils.rankSource(a.source) -
                                KeychainRecoveryUtils.rankSource(b.source)
                        );
                    for (const r of legacy) {
                        if (seen.has(r.data)) continue;
                        seen.add(r.data);
                        if (reviewDivergence(r.data, live.data)) {
                            result.divergentDataFound.push(r);
                        }
                    }
                    continue;
                }
                result.otherDataFound.push(...keyResults);
            }

            console.log(
                `[Recovery] Scan complete. Settings found: ${result.settingsFound.length}, Other data: ${result.otherDataFound.length}, Divergent: ${result.divergentDataFound.length}`
            );
        } catch (error) {
            console.error('[Recovery] Error during scan:', error);
            result.error = String(error);
        }

        return result;
    }

    /**
     * Restores settings from a recovered source to current storage
     */
    public async restoreSettings(recoveryResult: RecoveryResult): Promise<{
        success: boolean;
        error?: string;
        nodesRestored?: number;
    }> {
        console.log(
            `[Recovery] Attempting to restore settings from ${recoveryResult.source}...`
        );

        try {
            // Parse the settings to validate
            const settings = JSON.parse(recoveryResult.data);

            if (!settings || typeof settings !== 'object') {
                return {
                    success: false,
                    error: 'Invalid settings format'
                };
            }

            const nodeCount = settings.nodes?.length || 0;

            // Write to current storage
            const writeSuccess = await Storage.setItem(
                STORAGE_KEY,
                recoveryResult.data
            );

            if (!writeSuccess) {
                return {
                    success: false,
                    error: 'Failed to write to storage'
                };
            }

            // See restoreDataKey: a read-back is only evidence of a
            // successful write if it matches what was written.
            const verifyData = await Storage.getItem(STORAGE_KEY);
            if (verifyData !== recoveryResult.data) {
                return {
                    success: false,
                    error: 'Verification failed after write'
                };
            }

            console.log(
                `[Recovery] Successfully restored ${nodeCount} node(s)`
            );

            return {
                success: true,
                nodesRestored: nodeCount
            };
        } catch (error) {
            console.error('[Recovery] Error restoring settings:', error);
            return {
                success: false,
                error: String(error)
            };
        }
    }

    /**
     * Restores a specific data key from a recovered source
     */
    public async restoreDataKey(recoveryResult: RecoveryResult): Promise<{
        success: boolean;
        error?: string;
    }> {
        console.log(
            `[Recovery] Attempting to restore ${recoveryResult.key} from ${recoveryResult.source}...`
        );

        try {
            // Write to current storage
            const writeSuccess = await Storage.setItem(
                recoveryResult.key,
                recoveryResult.data
            );

            if (!writeSuccess) {
                return {
                    success: false,
                    error: 'Failed to write to storage'
                };
            }

            // Verify the write by reading the value back and comparing it
            // against what was sent. A truthiness check cannot tell the value
            // just written from an older copy the key is still holding, so it
            // reports success while the data on disk is the data being
            // replaced. It catches the unwritten case only incidentally,
            // because Storage.getItem resolves `false` for a missing key
            // rather than throwing.
            const verifyData = await Storage.getItem(recoveryResult.key);
            if (verifyData !== recoveryResult.data) {
                return {
                    success: false,
                    error: 'Verification failed after write'
                };
            }

            console.log(
                `[Recovery] Successfully restored ${recoveryResult.key}`
            );

            return { success: true };
        } catch (error) {
            console.error(
                `[Recovery] Error restoring ${recoveryResult.key}:`,
                error
            );
            return {
                success: false,
                error: String(error)
            };
        }
    }

    /**
     * Order in which legacy sources are trusted when the same key was found in
     * more than one of them.
     *
     * `scanKey` returns one result per source, so `otherDataFound` can hold up
     * to four copies of a key, written at different times. Restoring them all
     * would write the key several times and leave whichever came last in the
     * array, which is arbitrary.
     *
     * Newest writer first, from git history:
     * - EncryptedStorage: v0.7.1 to v0.9.4. It never held any of the
     *   `OTHER_KEYS` names, so it can't produce a result here.
     * - Unprefixed keychain: from v0.9.5, which also renamed the keys.
     * - `zeus:` prefix: from v0.12.2. As a restore candidate,
     *   `prefixed-cloud` only shows up when the current read misses (the
     *   stuck-desync case), and then it is newer than the unprefixed copies.
     *   For opted-in keys the scan reads it even when current storage has the
     *   key, but only to compare (divergentDataFound), never to restore.
     *
     * Whether `unprefixed-local` should rank above `unprefixed-cloud` is
     * unverified: before v0.12.2 `Storage` wrote with `cloudSync: false`, but
     * on iOS that flag may not have controlled which partition was used.
     * Local stays first to match `migrateKey`, which reads local first.
     */
    private static readonly SOURCE_PRECEDENCE: Array<RecoveryResult['source']> =
        [
            'prefixed-cloud',
            'unprefixed-local',
            'unprefixed-cloud',
            'encrypted-storage'
        ];

    /**
     * Position of a source in SOURCE_PRECEDENCE. An unranked source sorts last
     * rather than first, so adding a source without updating the list cannot
     * silently win.
     */
    private static rankSource(source: RecoveryResult['source']): number {
        const index = KeychainRecoveryUtils.SOURCE_PRECEDENCE.indexOf(source);
        return index === -1
            ? KeychainRecoveryUtils.SOURCE_PRECEDENCE.length
            : index;
    }

    /**
     * Groups recovery results by key: one group per key, most trusted first.
     *
     * Results for a key are returned newest-trusted-first, so `[0]` is the
     * copy `restoreOtherData` would write and the rest are what a UI can offer
     * as alternatives.
     */
    public groupByKey(
        results: RecoveryResult[]
    ): Map<string, RecoveryResult[]> {
        const grouped = new Map<string, RecoveryResult[]>();

        for (const result of results) {
            const existing = grouped.get(result.key);
            if (existing) {
                existing.push(result);
            } else {
                grouped.set(result.key, [result]);
            }
        }

        const rank = KeychainRecoveryUtils.rankSource;

        for (const [, group] of grouped) {
            group.sort((a, b) => rank(a.source) - rank(b.source));
        }

        return grouped;
    }

    /**
     * Restores one entry per key, taking the most trusted source for each.
     *
     * Returns a result per key rather than a single boolean: one key failing
     * to write says nothing about the others, and the caller needs to be able
     * to tell the user which came back.
     */
    public async restoreOtherData(results: RecoveryResult[]): Promise<{
        restored: string[];
        failed: Array<{ key: string; error: string }>;
    }> {
        const restored: string[] = [];
        const failed: Array<{ key: string; error: string }> = [];

        for (const [key, group] of this.groupByKey(results)) {
            const result = await this.restoreDataKey(group[0]);
            if (result.success) {
                restored.push(key);
            } else {
                failed.push({ key, error: result.error ?? 'Unknown error' });
            }
        }

        return { restored, failed };
    }

    /**
     * Gets a human-readable source name
     */
    public getSourceDisplayName(source: RecoveryResult['source']): string {
        switch (source) {
            case 'current':
                return 'Current Storage';
            case 'prefixed-cloud':
                return 'iCloud Keychain (Current Format)';
            case 'unprefixed-local':
                return 'Legacy Local Keychain';
            case 'unprefixed-cloud':
                return 'iCloud Keychain';
            case 'encrypted-storage':
                return 'Legacy Encrypted Storage';
            default:
                return 'Unknown';
        }
    }

    /**
     * Parses settings data to extract node information for display
     */
    public parseSettingsPreview(data: string): {
        nodeCount: number;
        nodeNames: string[];
        selectedNode: number;
    } | null {
        try {
            const settings = JSON.parse(data);
            const nodes = settings.nodes || [];
            return {
                nodeCount: nodes.length,
                nodeNames: nodes.map(
                    (n: Node, i: number) =>
                        n.nickname || n.host || `Node ${i + 1}`
                ),
                selectedNode: settings.selectedNode || 0
            };
        } catch {
            return null;
        }
    }

    /**
     * DEV ONLY: Copies current wallet configs to all legacy storage locations for testing
     */
    public async copyToLegacyLocations(): Promise<{
        success: boolean;
        locations: string[];
        error?: string;
    }> {
        // Development seeding helper only. Guarded internally (not just at
        // the UI) because it is the last remaining writer of unprefixed
        // keychain entries: in a release build it could resurrect exactly
        // the data the keychain cleanup purge deletes.
        if (!__DEV__) {
            return {
                success: false,
                locations: [],
                error: 'copyToLegacyLocations is only available in dev builds'
            };
        }

        console.log(
            '[Recovery DEV] Copying current settings to legacy locations...'
        );

        const locations: string[] = [];

        try {
            // Read current settings
            const currentData = await this.readFromCurrentStorage(STORAGE_KEY);
            if (!currentData) {
                return {
                    success: false,
                    locations: [],
                    error: 'No current settings found to copy'
                };
            }

            // Copy to unprefixed local keychain
            try {
                await Keychain.setInternetCredentials(
                    STORAGE_KEY,
                    STORAGE_KEY,
                    currentData
                );
                locations.push('unprefixed-local');
                console.log(
                    '[Recovery DEV] Copied to unprefixed local keychain'
                );
            } catch (e) {
                console.warn(
                    '[Recovery DEV] Failed to copy to unprefixed local:',
                    e
                );
            }

            // Copy to unprefixed cloud keychain (iOS only)
            if (Platform.OS === 'ios') {
                try {
                    await Keychain.setInternetCredentials(
                        STORAGE_KEY,
                        STORAGE_KEY,
                        currentData,
                        { cloudSync: true }
                    );
                    locations.push('unprefixed-cloud');
                    console.log(
                        '[Recovery DEV] Copied to unprefixed cloud keychain'
                    );
                } catch (e) {
                    console.warn(
                        '[Recovery DEV] Failed to copy to unprefixed cloud:',
                        e
                    );
                }
            }

            // Copy to EncryptedStorage
            try {
                await EncryptedStorage.setItem(STORAGE_KEY, currentData);
                locations.push('encrypted-storage');
                console.log('[Recovery DEV] Copied to EncryptedStorage');
            } catch (e) {
                console.warn(
                    '[Recovery DEV] Failed to copy to EncryptedStorage:',
                    e
                );
            }

            console.log(
                `[Recovery DEV] Copied to ${locations.length} legacy locations`
            );

            return {
                success: locations.length > 0,
                locations
            };
        } catch (error) {
            console.error(
                '[Recovery DEV] Error copying to legacy locations:',
                error
            );
            return {
                success: false,
                locations,
                error: String(error)
            };
        }
    }

    /**
     * DEV ONLY: Clears all legacy storage locations
     * IMPORTANT: Backs up and restores current settings to prevent accidental data loss
     */
    public async clearLegacyLocations(): Promise<{
        success: boolean;
        cleared: string[];
        error?: string;
    }> {
        // Guarded internally for the same reason as copyToLegacyLocations,
        // and with more at stake: this deletes the unprefixed keychain and
        // EncryptedStorage entries that scanForRecoverableData exists to
        // find, which for anyone who has not yet restored them are the only
        // remaining copy of their wallet configurations.
        if (!__DEV__) {
            return {
                success: false,
                cleared: [],
                error: 'clearLegacyLocations is only available in dev builds'
            };
        }

        console.log('[Recovery DEV] Clearing legacy storage locations...');

        const cleared: string[] = [];

        try {
            // CRITICAL: Back up current settings first
            const currentSettings = await this.readFromCurrentStorage(
                STORAGE_KEY
            );
            console.log(
                '[Recovery DEV] Backed up current settings:',
                currentSettings ? 'yes' : 'no'
            );

            // Clear unprefixed local keychain
            try {
                await Keychain.resetInternetCredentials({
                    server: STORAGE_KEY
                });
                cleared.push('unprefixed-local');
                console.log('[Recovery DEV] Cleared unprefixed local keychain');
            } catch (e) {
                console.warn(
                    '[Recovery DEV] Failed to clear unprefixed local:',
                    e
                );
            }

            // Clear unprefixed cloud keychain (iOS only)
            if (Platform.OS === 'ios') {
                try {
                    await Keychain.resetInternetCredentials({
                        server: STORAGE_KEY,
                        cloudSync: true
                    });
                    cleared.push('unprefixed-cloud');
                    console.log(
                        '[Recovery DEV] Cleared unprefixed cloud keychain'
                    );
                } catch (e) {
                    console.warn(
                        '[Recovery DEV] Failed to clear unprefixed cloud:',
                        e
                    );
                }
            }

            // Clear EncryptedStorage
            try {
                await EncryptedStorage.removeItem(STORAGE_KEY);
                cleared.push('encrypted-storage');
                console.log('[Recovery DEV] Cleared EncryptedStorage');
            } catch (e) {
                console.warn(
                    '[Recovery DEV] Failed to clear EncryptedStorage:',
                    e
                );
            }

            // CRITICAL: Verify current settings still exist, restore if lost
            const verifySettings = await this.readFromCurrentStorage(
                STORAGE_KEY
            );
            if (!verifySettings && currentSettings) {
                console.warn(
                    '[Recovery DEV] Current settings were lost! Restoring...'
                );
                await Storage.setItem(STORAGE_KEY, currentSettings);
                const restored = await this.readFromCurrentStorage(STORAGE_KEY);
                if (restored) {
                    console.log(
                        '[Recovery DEV] Successfully restored current settings'
                    );
                } else {
                    console.error(
                        '[Recovery DEV] Failed to restore current settings!'
                    );
                    return {
                        success: false,
                        cleared,
                        error: 'Current settings were lost and could not be restored'
                    };
                }
            }

            console.log(
                `[Recovery DEV] Cleared ${cleared.length} legacy locations`
            );

            return {
                success: cleared.length > 0,
                cleared
            };
        } catch (error) {
            console.error(
                '[Recovery DEV] Error clearing legacy locations:',
                error
            );
            return {
                success: false,
                cleared,
                error: String(error)
            };
        }
    }
}

const keychainRecoveryUtils = new KeychainRecoveryUtils();
export default keychainRecoveryUtils;
