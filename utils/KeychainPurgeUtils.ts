import { Platform } from 'react-native';
import EncryptedStorage from 'react-native-encrypted-storage';

import Storage, {
    KEY_PREFIX,
    getInternetPasswordServers,
    getRawItem,
    setRawLocalItem,
    removeRawItem
} from '../storage';

import { CURRENCY_CODES_KEY, STORAGE_KEY } from '../stores/SettingsStore';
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
import { IS_BACKED_UP_KEY, KEYCHAIN_DESYNC_KEY } from './MigrationUtils';
import { keychainSurvivedReinstall } from './KeychainReinstallUtils';
import { LSPS_ORDERS_KEY } from '../stores/LSPStore';
import {
    SWAPS_KEY,
    REVERSE_SWAPS_KEY,
    SWAPS_RESCUE_KEY,
    SWAPS_LAST_USED_KEY
} from './SwapUtils';
import {
    LNC_STORAGE_KEY,
    hash as lncHash
} from '../backends/LNC/credentialStore';

// Not exported by SettingsStore; same local definition as KeychainRecoveryUtils
const LEGACY_STORAGE_KEY = 'zeus-settings';

// v2: v1 passes set the flag while refusing the retired secrets (see
// migratedCounterpartServers and isXprvCache), so those installs run once more
const AUTO_PURGE_KEY = 'keychain-autopurge-v2';

const CASHU_KEY_SUFFIXES = [
    'cashu-mintUrls',
    'cashu-selectedMintUrl',
    'cashu-totalBalanceSats',
    'cashu-invoices',
    'cashu-payments',
    'cashu-received-tokens',
    'cashu-sent-tokens',
    'cashu-seed-version',
    'cashu-seed-phrase',
    'cashu-seed'
];

const CASHU_WALLET_KEY_SUFFIXES = [
    'mintInfo',
    'counter',
    'proofs',
    'balance',
    'pubkey'
];

/**
 * The static half of the unprefixed legacy key catalog: every fixed key that
 * keychainCloudSyncMigration copies into the zeus: namespace. Kept in sync
 * with MigrationUtils' migrationKeys by a source-level drift-guard test.
 */
const STATIC_LEGACY_KEYS = [
    STORAGE_KEY,
    LEGACY_STORAGE_KEY,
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
    ACTIVITY_FILTERS_KEY,
    IS_BACKED_UP_KEY,
    LSPS_ORDERS_KEY,
    SWAPS_KEY,
    REVERSE_SWAPS_KEY,
    SWAPS_RESCUE_KEY,
    SWAPS_LAST_USED_KEY
];

export interface PurgeScan {
    /** All synchronizable internet-password items (zeus:* and unprefixed). iOS only. */
    syncServers: string[];
    /** Device-local unprefixed legacy entries. */
    legacyLocalServers: string[];
    /** Legacy pre-keychain settings blob in EncryptedStorage. */
    hasLegacyEncryptedSettings: boolean;
}

export interface PurgeResult {
    /** Entries that existed and were deleted. */
    deleted: number;
    /** Entries whose deletion threw; a re-run retries them. */
    failures: string[];
    /**
     * Entries refused because deleting them could destroy the only copy of
     * something. These are not failures: a re-run will refuse them again
     * unless the migrated counterpart appears.
     */
    skipped: string[];
}

/**
 * Maps an unprefixed legacy server to the zeus:-prefixed servers that stand
 * for it; any one of them existing makes it deletable. Normally that is the
 * copy the 2026 keychain migration made. The lone rename in that migration is
 * the settings blob: the legacy v1 blob's successor is the v2 blob, not a
 * prefixed copy of the v1 key. '<nodeDir>-cashu-seed' was copied, but
 * CashuStore.initializeWallets deletes the copy as soon as the wallet has a
 * '<nodeDir>-cashu-seed-phrase' (CDK runs off the mnemonic), so the phrase
 * retires the unprefixed seed bytes the same way.
 */
const migratedCounterpartServers = (server: string): string[] => {
    if (server === LEGACY_STORAGE_KEY) return [`${KEY_PREFIX}${STORAGE_KEY}`];
    if (server.endsWith('-cashu-seed')) {
        return [`${KEY_PREFIX}${server}`, `${KEY_PREFIX}${server}-phrase`];
    }
    return [`${KEY_PREFIX}${server}`];
};

/**
 * '<pubkey>-extended-private-keys' cached master keys derived from
 * the wallet seed. The 2026 migration never copied it, no build reads it any
 * more, and NodeInfoStore deletes the zeus: entry on every connect, so it
 * never has a counterpart and is never the only copy of anything.
 */
const isXprvCache = (server: string): boolean =>
    server.endsWith('-extended-private-keys');

const isSettingsBlob = (server: string): boolean =>
    server === STORAGE_KEY || server === LEGACY_STORAGE_KEY;

/**
 * Device-local key that receives a synchronizable legacy settings blob the
 * purge may not delete (see executePurge). Only the purge writes it and only
 * Keychain Recovery reads it, so no legacy load path picks it up.
 */
export const iCloudCopyKey = (server: string): string =>
    `${server}-icloud-copy`;

export const SETTINGS_ICLOUD_COPY_KEYS = [STORAGE_KEY, LEGACY_STORAGE_KEY].map(
    iCloudCopyKey
);

// The node fields that nothing else on the device can rebuild
const WALLET_SECRET_FIELDS = [
    'seedPhrase',
    'walletPassword',
    'adminMacaroon',
    'ldkMnemonic',
    'ldkPassphrase',
    'macaroonHex',
    'rune',
    'accessKey',
    'username',
    'password',
    'pairingPhrase',
    'nostrWalletConnectUrl'
];

const parseNodes = (settingsJson: string): any[] => {
    const settings = JSON.parse(settingsJson);
    if (!settings || typeof settings !== 'object') {
        throw new Error('settings blob is not an object');
    }
    return Array.isArray(settings.nodes) ? settings.nodes : [];
};

const hasValue = (value: any): boolean =>
    value !== undefined &&
    value !== null &&
    value !== '' &&
    !(Array.isArray(value) && value.length === 0);

// Missing values default the same way SettingsStore.updateNodeProperties does
const nodeImplementation = (node: any): string => node?.implementation || 'lnd';

/**
 * The node fields, besides its secrets, that tell one wallet of an
 * implementation from another. LNC and NWC have none: the pairing phrase
 * and the connection URL are the identity. An implementation not listed
 * here has no known identity, so its nodes are never treated as covered.
 */
const walletIdentity = (node: any): any[] | null => {
    switch (nodeImplementation(node)) {
        case 'lndhub':
            return [node.lndhubUrl];
        case 'lnd':
        case 'cln-rest':
            return [node.host, node.port];
        case 'embedded-lnd':
            return [node.lndDir || 'lnd'];
        case 'ldk-node':
            return [node.ldkNodeDir];
        case 'lightning-node-connect':
        case 'nostr-wallet-connect':
            return [];
        default:
            return null;
    }
};

const sameValue = (a: any, b: any): boolean =>
    JSON.stringify(a) === JSON.stringify(b);

/**
 * Whether the live settings blob holds every wallet of a legacy settings
 * blob: each legacy node needs a live node with the same implementation,
 * the same identity fields (see walletIdentity) and the same value for
 * every secret field the legacy node has set. Nickname and other settings
 * may differ. A legacy node with no secrets is never covered, since there
 * is nothing to show the live node is the same wallet. Throws when either
 * blob does not parse.
 */
export const liveSettingsCoverLegacy = (
    legacyJson: string,
    liveJson: string
): boolean => {
    const liveNodes = parseNodes(liveJson);
    return parseNodes(legacyJson).every((node: any) => {
        const secrets = WALLET_SECRET_FIELDS.filter((field) =>
            hasValue(node?.[field])
        );
        if (secrets.length === 0) return false;
        const identity = walletIdentity(node);
        if (identity === null) return false;
        return liveNodes.some(
            (live: any) =>
                live &&
                typeof live === 'object' &&
                nodeImplementation(live) === nodeImplementation(node) &&
                sameValue(walletIdentity(live), identity) &&
                secrets.every((field) => sameValue(live?.[field], node[field]))
        );
    });
};

const probeExists = async (server: string): Promise<boolean> => {
    try {
        return (await getRawItem(server, false)) !== null;
    } catch {
        return false;
    }
};

/**
 * Reconstructs every dynamic unprefixed key the 2026 keychain migration
 * knew how to derive: per-note keys from the notes index, LNC credential
 * keys from each node's pairing phrase, and Cashu keys from each embedded
 * node's lndDir and mint list. Reads the UNPREFIXED sources (that is what
 * is being purged); used on Android, where there is no native enumeration.
 */
const deriveDynamicLegacyKeys = async (): Promise<string[]> => {
    const keys: string[] = [];

    try {
        const notesIndex = await getRawItem(NOTES_KEY, false);
        if (notesIndex) {
            const noteKeys = JSON.parse(notesIndex);
            if (Array.isArray(noteKeys)) keys.push(...noteKeys);
        }
    } catch {
        // ignore, static catalog still covers the index itself
    }

    try {
        const settingsJson =
            (await getRawItem(STORAGE_KEY, false)) ||
            (await Storage.getItem(STORAGE_KEY)) ||
            '';
        const settings = settingsJson ? JSON.parse(settingsJson) : {};
        if (Array.isArray(settings.nodes)) {
            for (const node of settings.nodes) {
                if (
                    node.implementation === 'lightning-node-connect' &&
                    node.pairingPhrase
                ) {
                    const baseKey = `${LNC_STORAGE_KEY}:${lncHash(
                        node.pairingPhrase
                    )}`;
                    keys.push(baseKey, `${baseKey}:host`);
                }
                if (node.implementation === 'embedded-lnd') {
                    const lndDir = node.lndDir || 'lnd';
                    for (const suffix of CASHU_KEY_SUFFIXES) {
                        keys.push(`${lndDir}-${suffix}`);
                    }
                    try {
                        const mintUrlsJson = await getRawItem(
                            `${lndDir}-cashu-mintUrls`,
                            false
                        );
                        const mintUrls = mintUrlsJson
                            ? JSON.parse(mintUrlsJson)
                            : [];
                        if (Array.isArray(mintUrls)) {
                            for (const mintUrl of mintUrls) {
                                for (const suffix of CASHU_WALLET_KEY_SUFFIXES) {
                                    keys.push(
                                        `${lndDir}==${mintUrl}-${suffix}`
                                    );
                                }
                            }
                        }
                    } catch {
                        // ignore malformed mint list
                    }
                }
            }
        }
    } catch {
        // ignore, purge simply covers less
    }

    return keys;
};

/**
 * Finds every keychain location that still holds legacy or iCloud-synced
 * copies of app data. On iOS this is authoritative (native enumeration of
 * both keychain partitions); on Android, which has no synchronizable
 * partition, candidates come from the reconstructed legacy key catalog.
 *
 * The iCloud-synced copies exist because of the react-native-keychain
 * cloudSync bug (oblador/react-native-keychain#800). This purge, the desync
 * migration, and the patch are transitional; retirement is tracked in
 * ZeusLN/zeus#4403.
 */
export const scanPurgeCandidates = async (): Promise<PurgeScan> => {
    const hasLegacyEncryptedSettings = !!(await EncryptedStorage.getItem(
        LEGACY_STORAGE_KEY
    ));

    if (Platform.OS === 'ios') {
        const syncServers = await getInternetPasswordServers(true);
        // The iCloud copies are the purge's own output, not legacy data
        const legacyLocalServers = (
            await getInternetPasswordServers(false)
        ).filter(
            (server) =>
                !server.startsWith(KEY_PREFIX) &&
                !SETTINGS_ICLOUD_COPY_KEYS.includes(server)
        );
        return { syncServers, legacyLocalServers, hasLegacyEncryptedSettings };
    }

    const candidates = [
        ...STATIC_LEGACY_KEYS,
        ...(await deriveDynamicLegacyKeys())
    ];
    const seen = new Set<string>();
    const legacyLocalServers: string[] = [];
    for (const key of candidates) {
        if (seen.has(key)) continue;
        seen.add(key);
        if (await probeExists(key)) legacyLocalServers.push(key);
    }
    return { syncServers: [], legacyLocalServers, hasLegacyEncryptedSettings };
};

/**
 * Safety gate that must pass before any deletion:
 * - the live (zeus:-prefixed, device-local) settings blob exists and parses,
 *   which also makes the purge a no-op after Clear All Data style wipes;
 * - every zeus:* synchronizable entry slated for deletion has a device-local
 *   counterpart. A missing one is copied over (with equality verification)
 *   before the purge may proceed, so the synchronizable copy is never the
 *   last copy of anything. Local copies that DIFFER from the synchronizable
 *   ones are expected and fine: after the desync migration all writes go to
 *   the local partition, so local is the fresher of the two.
 *
 * After a reinstall on the same device (keychainSurvivedReinstall) nothing
 * is copied: the synchronizable entries belong to the earlier install, and
 * copying them would restore the data the reinstall discarded. executePurge
 * then keeps every synchronizable entry without an identical local copy.
 */
export const verifyPurgePreflight = async (
    scan: PurgeScan
): Promise<{ ok: boolean; reason?: string }> => {
    try {
        const settingsJson = await Storage.getItem(STORAGE_KEY);
        if (!settingsJson) {
            return { ok: false, reason: 'missing-settings' };
        }
        const settings = JSON.parse(settingsJson);
        if (!settings || typeof settings !== 'object') {
            return { ok: false, reason: 'invalid-settings' };
        }
    } catch {
        return { ok: false, reason: 'invalid-settings' };
    }

    if (scan.syncServers.length > 0 && (await keychainSurvivedReinstall())) {
        return { ok: true };
    }

    for (const server of scan.syncServers) {
        if (!server.startsWith(KEY_PREFIX)) continue;
        const local = await getRawItem(server, false);
        if (local !== null) continue;
        const syncValue = await getRawItem(server, true);
        if (!syncValue) continue; // nothing of value to preserve
        await setRawLocalItem(server, syncValue);
        const verify = await getRawItem(server, false);
        if (verify !== syncValue) {
            return { ok: false, reason: `copy-failed:${server}` };
        }
    }

    return { ok: true };
};

const lncPairingPhrases = (settingsJson: unknown): string[] => {
    if (typeof settingsJson !== 'string' || !settingsJson) return [];
    try {
        const settings = JSON.parse(settingsJson);
        if (!Array.isArray(settings?.nodes)) return [];
        return settings.nodes
            .filter(
                (node: any) =>
                    node?.implementation === 'lightning-node-connect' &&
                    typeof node.pairingPhrase === 'string' &&
                    node.pairingPhrase
            )
            .map((node: any) => node.pairingPhrase);
    } catch {
        return [];
    }
};

/**
 * Builds up to v0.9.4 kept LNC credentials (pairing phrase, local and remote
 * keys) in EncryptedStorage under lnc-rn:<sha256(pairingPhrase)> and :host.
 * The storage migration copied them to the keychain and left the
 * originals. EncryptedStorage cannot list its keys, so they are named from
 * the pairing phrases in the legacy settings blob (the only record of
 * wallets deleted since the migration) and in the live settings. An entry
 * of a wallet that is still configured is only removed once its keychain
 * copy exists.
 */
const purgeLegacyLncEntries = async (
    skipped: string[]
): Promise<{ deleted: number; failures: string[] }> => {
    let deleted = 0;
    const failures: string[] = [];
    let legacyJson: unknown = null;
    let liveJson: unknown = null;
    try {
        legacyJson = await EncryptedStorage.getItem(LEGACY_STORAGE_KEY);
    } catch {
        // nothing to name entries from
    }
    try {
        liveJson = await Storage.getItem(STORAGE_KEY);
    } catch {
        // handled below: every entry then needs its keychain copy
    }

    // Without readable live settings, any entry may belong to a configured
    // wallet
    const liveKnown = typeof liveJson === 'string' && !!liveJson;
    const livePhrases = new Set(lncPairingPhrases(liveJson));
    const phrases = new Set([...lncPairingPhrases(legacyJson), ...livePhrases]);

    for (const phrase of phrases) {
        const baseKey = `${LNC_STORAGE_KEY}:${lncHash(phrase)}`;
        for (const key of [baseKey, `${baseKey}:host`]) {
            try {
                // iOS removeItem rejects when the item does not exist
                if ((await EncryptedStorage.getItem(key)) === null) continue;
                if (
                    (!liveKnown || livePhrases.has(phrase)) &&
                    (await getRawItem(`${KEY_PREFIX}${key}`, false)) === null
                ) {
                    skipped.push(key);
                    continue;
                }
                await EncryptedStorage.removeItem(key);
                deleted++;
            } catch {
                failures.push(key);
            }
        }
    }

    return { deleted, failures };
};

/**
 * Deletes all scanned locations. Order is chosen for crash safety: stale
 * unprefixed entries go first and the zeus:* synchronizable entries last,
 * so the redundant copy of live data survives the longest. Re-runnable;
 * callers must have run verifyPurgePreflight on the same scan first.
 *
 * After a reinstall on the same device the desync migration never ran, so a
 * local entry under the same key was written by this install and is not a
 * copy of the synchronizable one (the settings blob always exists locally,
 * while the synchronizable one holds the earlier install's wallets). A
 * synchronizable entry is then deleted only when a local copy has the
 * identical value.
 */
export const executePurge = async (scan: PurgeScan): Promise<PurgeResult> => {
    let deleted = 0;
    const failures: string[] = [];
    const skipped: string[] = [];
    // Asked before anything is deleted
    const reinstalled =
        scan.syncServers.length > 0 && (await keychainSurvivedReinstall());

    const remove = async (server: string, cloudSync: boolean) => {
        try {
            // resetInternetCredentials succeeds on a missing item, so probe
            // first: `deleted` reports items that were actually removed, not
            // deletion attempts.
            const existed = (await getRawItem(server, cloudSync)) !== null;
            await removeRawItem(server, cloudSync);
            if (existed) deleted++;
        } catch {
            failures.push(server);
        }
    };

    // An unprefixed entry is only deletable when the 2026 migration's
    // zeus:-prefixed copy of it exists: the migration's key catalog was not
    // exhaustive across app versions, so an unmatched unprefixed entry may
    // be the only copy of something. An unreadable counterpart also skips
    // (deletion needs positive evidence of the copy, not an error). The
    // xprv cache is the exception: it is derived, never migrated, and the
    // app only ever deletes it, so waiting for a counterpart would keep it
    // in iCloud forever.
    //
    // For a settings blob the counterpart always exists (the preflight
    // requires the live blob), so its existence proves nothing. The live
    // blob can also lack wallets the legacy blob has: migrateKey prefers the
    // device-local original over the synchronizable copy, and v0.12.0 and
    // v0.12.1 wrote only to the synchronizable copy. A legacy settings blob
    // is therefore deletable only when the live blob holds every wallet in
    // it; one that cannot be read or parsed is kept.
    const hasMigratedCounterpart = async (
        server: string,
        read: () => Promise<string | false | null>
    ): Promise<boolean> => {
        if (isXprvCache(server)) return true;
        try {
            if (isSettingsBlob(server)) {
                const live = await getRawItem(
                    `${KEY_PREFIX}${STORAGE_KEY}`,
                    false
                );
                const legacy = await read();
                if (live === null || !legacy) return false;
                return liveSettingsCoverLegacy(legacy, live);
            }
            for (const counterpart of migratedCounterpartServers(server)) {
                if ((await getRawItem(counterpart, false)) !== null) {
                    return true;
                }
            }
            return false;
        } catch {
            return false;
        }
    };

    for (const server of scan.legacyLocalServers) {
        if (
            !(await hasMigratedCounterpart(server, () =>
                getRawItem(server, false)
            ))
        ) {
            skipped.push(server);
            continue;
        }
        await remove(server, false);
    }

    const unprefixedSync = scan.syncServers.filter(
        (server) => !server.startsWith(KEY_PREFIX)
    );
    const prefixedSync = scan.syncServers.filter((server) =>
        server.startsWith(KEY_PREFIX)
    );

    // Reinstall variant of hasMigratedCounterpart for synchronizable entries:
    // a counterpart only counts when it holds the same value
    const hasIdenticalCounterpart = async (
        server: string
    ): Promise<boolean> => {
        if (isXprvCache(server)) return true;
        try {
            const syncValue = await getRawItem(server, true);
            if (!syncValue) return true; // nothing of value to keep
            for (const counterpart of migratedCounterpartServers(server)) {
                if ((await getRawItem(counterpart, false)) === syncValue) {
                    return true;
                }
            }
            return false;
        } catch {
            return false;
        }
    };

    // A synchronizable settings blob the live blob does not cover must not
    // stay in iCloud either: a fresh install on another device loads it as
    // its live settings (migrateKey falls back to it), and that device's
    // purge then deletes it here too. It is copied to a device-local key
    // instead, and the synchronizable item is deleted only once the copy
    // reads back the same. A copy that already holds something else is left
    // alone, and the synchronizable item with it.
    const moveToDevice = async (server: string) => {
        const copyKey = iCloudCopyKey(server);
        try {
            const value = await getRawItem(server, true);
            if (!value) {
                skipped.push(server);
                return;
            }
            const existing = await getRawItem(copyKey, false);
            if (existing === null) {
                await setRawLocalItem(copyKey, value);
                if ((await getRawItem(copyKey, false)) !== value) {
                    // Ours, written just now: clear it so a re-run can
                    // write it again
                    await removeRawItem(copyKey, false);
                    failures.push(server);
                    return;
                }
            } else if (existing !== value) {
                skipped.push(server);
                return;
            }
        } catch {
            failures.push(server);
            return;
        }
        await remove(server, true);
    };

    for (const server of unprefixedSync) {
        if (reinstalled) {
            if (!(await hasIdenticalCounterpart(server))) {
                skipped.push(server);
                continue;
            }
        } else if (
            !(await hasMigratedCounterpart(server, () =>
                getRawItem(server, true)
            ))
        ) {
            if (isSettingsBlob(server)) {
                await moveToDevice(server);
            } else {
                skipped.push(server);
            }
            continue;
        }
        await remove(server, true);
    }

    for (const server of prefixedSync) {
        // Last line of defense: never delete the only copy of live data
        const local = await getRawItem(server, false);
        const syncValue = await getRawItem(server, true);
        if (
            syncValue &&
            (local === null || (reinstalled && local !== syncValue))
        ) {
            skipped.push(server);
            continue;
        }
        await remove(server, true);
    }

    // Before the legacy blob: it may be the only record of the pairing
    // phrases these entries are named after
    const lnc = await purgeLegacyLncEntries(skipped);
    deleted += lnc.deleted;
    failures.push(...lnc.failures);

    // Kept while an LNC entry it names failed to delete, so a re-run can
    // still find that entry
    if (scan.hasLegacyEncryptedSettings && lnc.failures.length === 0) {
        try {
            await EncryptedStorage.removeItem(LEGACY_STORAGE_KEY);
            deleted++;
        } catch {
            failures.push(LEGACY_STORAGE_KEY);
        }
    }

    return { deleted, failures, skipped };
};

let autoPurgeInFlight = false;

/**
 * One-shot automatic cleanup of the legacy and iCloud-synced keychain
 * copies: iOS only, and only after the desync migration has completed, so
 * every zeus:* entry already has a device-local copy before its
 * synchronizable twin is deleted. Runs the same scan, preflight, and purge
 * as the manual Tools > Keychain Cleanup screen.
 *
 * The done flag is set only when a pass ends with zero failures, so a
 * partial pass retries on the next boot. Entries skipped by the safety
 * checks (no migrated counterpart, or sole surviving copy) do not block the
 * flag: they are deliberate refusals, and the Tools screen remains
 * available for them.
 *
 * Deleting synchronizable entries propagates through the Apple ID to every
 * device that has not run the desync migration yet, and desync only runs
 * when a device is OPENED on a patched build. The purge can fire on the
 * very boot desync completes, so a second device that merely auto-updated
 * in the background is exposed the same way as one still on an old build:
 * its wallets disappear when it is next opened. A grace period between
 * desync and purge was considered and rejected: it would keep the KEY-004
 * seeds in iCloud longer for every user in order to soften a sync behavior
 * that was never advertised and never actually transferred node-bound
 * wallets. Accepted deliberately, with no user-facing ceremony (whichever
 * device opens first purges, so no warning gives users an ordering they
 * could act on); the release notes disclose the outcome and the recovery
 * path (the purging device retains local copies of everything that was in
 * the sync partition, so restore from seed or a wallet-config export) and
 * that the unintended iCloud auto-restore on new devices ends.
 */
export const autoPurgeLegacyKeychain = async (): Promise<void> => {
    if (Platform.OS !== 'ios') return;
    if (autoPurgeInFlight) return;
    autoPurgeInFlight = true;
    try {
        const desyncDone = await EncryptedStorage.getItem(KEYCHAIN_DESYNC_KEY);
        if (desyncDone !== 'true') return;
        const done = await EncryptedStorage.getItem(AUTO_PURGE_KEY);
        if (done === 'true') return;

        const scan = await scanPurgeCandidates();
        const candidates =
            scan.syncServers.length +
            scan.legacyLocalServers.length +
            (scan.hasLegacyEncryptedSettings ? 1 : 0);
        if (candidates === 0) {
            await EncryptedStorage.setItem(AUTO_PURGE_KEY, 'true');
            return;
        }

        const preflight = await verifyPurgePreflight(scan);
        if (!preflight.ok) {
            // Covers post-wipe installs (missing-settings) and copy
            // failures; both retry on a later boot
            console.log(`Keychain auto-purge deferred: ${preflight.reason}`);
            return;
        }

        const result = await executePurge(scan);
        console.log(
            `Keychain auto-purge: ${result.deleted} deleted, ` +
                `${result.failures.length} failed, ${result.skipped.length} kept`
        );
        if (result.failures.length === 0) {
            await EncryptedStorage.setItem(AUTO_PURGE_KEY, 'true');
        }
    } catch (e) {
        console.error('Keychain auto-purge failed', e);
    } finally {
        autoPurgeInFlight = false;
    }
};
