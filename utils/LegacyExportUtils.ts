import { Alert, Platform } from 'react-native';
import RNFS from 'react-native-fs';
import EncryptedStorage from 'react-native-encrypted-storage';

import {
    LEGACY_CSV_EXPORT_REGEX,
    createShareStagingDir,
    dedupeFileNames,
    removeShareStagingDir,
    sweepStaleShareStaging
} from './ActivityCsvUtils';
import { NODE_CONFIG_EXPORT_SUFFIX } from './NodeConfigStagingUtils';
import { localeString } from './LocaleUtils';

// Older builds wrote activity CSVs and wallet config backups (connection
// credentials, not always encrypted) to the iOS Documents directory, which
// the Files app showed as the ZEUS folder. File sharing is now disabled, so
// those files are invisible to the user but still swept into iCloud/iTunes
// backups. They are not deleted behind the user's back: the startup
// migration only records that they exist, and after unlock, outside the POS
// till, the user is asked once per launch to share or delete confidently
// identified ZEUS exports, or to review and select files when other CSVs
// (such as custom-named exports) are also present. The cleanup flag is set
// only once listed files are verified gone (or when the user dismisses a
// reminder that only lists other CSVs).
export const LEGACY_EXPORT_CLEANUP_KEY = 'legacy-export-file-cleanup';
export const LEGACY_EXPORT_PROMPT_KEY = 'legacy-export-file-prompt';

export interface LegacyExportFiles {
    config: string[];
    csv: string[];
    otherCsv: string[];
}

export interface LegacyExportDeleteResult {
    deleted: string[];
    remaining: string[];
}

export interface LegacyExportShareResult {
    shared: boolean;
    failed: boolean;
}

const identifiedCount = (files: LegacyExportFiles) =>
    files.config.length + files.csv.length;

export const totalLegacyExportFiles = (files: LegacyExportFiles) =>
    files.config.length + files.csv.length + files.otherCsv.length;

// Lists confidently identified ZEUS exports (same patterns clearAllData
// purges with) plus any other top-level CSVs in iOS Documents (such as
// custom-named exports from the old Activity and Tools flows). Returns null
// when the directory cannot be listed, so callers retry on a later launch
// instead of treating "unknown" as "nothing there".
export const listLegacyExportFiles =
    async (): Promise<LegacyExportFiles | null> => {
        const files: LegacyExportFiles = { config: [], csv: [], otherCsv: [] };
        if (Platform.OS !== 'ios') return files;
        try {
            const entries = await RNFS.readDir(RNFS.DocumentDirectoryPath);
            for (const entry of entries) {
                if (!entry.isFile()) continue;
                if (entry.name.endsWith(NODE_CONFIG_EXPORT_SUFFIX)) {
                    files.config.push(entry.path);
                } else if (LEGACY_CSV_EXPORT_REGEX.test(entry.name)) {
                    files.csv.push(entry.path);
                } else if (/\.csv$/i.test(entry.name)) {
                    files.otherCsv.push(entry.path);
                }
            }
            return files;
        } catch (e) {
            console.warn('Error listing legacy export files:', e);
            return null;
        }
    };

export const markLegacyExportCleanupDone = async () => {
    await EncryptedStorage.setItem(LEGACY_EXPORT_CLEANUP_KEY, 'true');
    await EncryptedStorage.removeItem(LEGACY_EXPORT_PROMPT_KEY);
};

export const isLegacyExportPromptPending = async (): Promise<boolean> => {
    if (await EncryptedStorage.getItem(LEGACY_EXPORT_CLEANUP_KEY)) {
        return false;
    }
    return Boolean(await EncryptedStorage.getItem(LEGACY_EXPORT_PROMPT_KEY));
};

// getSettings runs its migration steps on every call (screen loads and
// every settings write), so this check runs once per launch. Repeating it
// would list Documents and rewrite the prompt key on each call while
// legacy files are pending, and read the cleanup flag from the keychain on
// each call after that.
let checkedThisSession = false;

// Startup migration step. Never deletes anything outside the share cache.
export const checkLegacyExportFiles = async (): Promise<void> => {
    if (checkedThisSession) return;
    checkedThisSession = true;
    // A completed share keeps its staged copies (see SHARE_STAGING_TTL_MS)
    // and the next share may never come, so every launch sweeps the stale
    // ones. Runs before the flag check: the legacy share sets the flag.
    await sweepStaleShareStaging();
    if (await EncryptedStorage.getItem(LEGACY_EXPORT_CLEANUP_KEY)) return;
    if (Platform.OS !== 'ios') {
        // Android Downloads stays user-visible; only clearAllData sweeps it
        await EncryptedStorage.setItem(LEGACY_EXPORT_CLEANUP_KEY, 'true');
        return;
    }
    const files = await listLegacyExportFiles();
    if (!files) return;
    if (totalLegacyExportFiles(files) === 0) {
        await markLegacyExportCleanupDone();
        return;
    }
    await EncryptedStorage.setItem(
        LEGACY_EXPORT_PROMPT_KEY,
        JSON.stringify({
            config: files.config.length,
            csv: files.csv.length,
            otherCsv: files.otherCsv.length
        })
    );
};

const getPendingLegacyExports = async (): Promise<LegacyExportFiles | null> => {
    if (await EncryptedStorage.getItem(LEGACY_EXPORT_CLEANUP_KEY)) {
        return null;
    }
    if (!(await EncryptedStorage.getItem(LEGACY_EXPORT_PROMPT_KEY))) {
        return null;
    }
    const files = await listLegacyExportFiles();
    if (!files) return null;
    if (totalLegacyExportFiles(files) === 0) {
        await markLegacyExportCleanupDone();
        return null;
    }
    return files;
};

// Attempts to unlink each path and verifies it is actually gone before
// counting it as deleted. An unlink error on an already-missing file
// (ENOENT) still resolves as deleted when exists() returns false; a
// transient failure (or an exists() error) leaves the path in remaining so
// the caller keeps cleanup pending and informs the user.
export const deleteLegacyExportPaths = async (
    paths: string[]
): Promise<LegacyExportDeleteResult> => {
    const deleted: string[] = [];
    const remaining: string[] = [];
    for (const path of paths) {
        try {
            await RNFS.unlink(path);
        } catch (e) {
            console.warn('Error deleting legacy export file:', e);
        }
        try {
            if (await RNFS.exists(path)) {
                remaining.push(path);
            } else {
                deleted.push(path);
            }
        } catch (e) {
            console.warn('Error verifying legacy export deletion:', e);
            remaining.push(path);
        }
    }
    return { deleted, remaining };
};

// Deletes only confidently identified ZEUS exports (never otherCsv). Marks
// cleanup complete only once every listed file is verified gone and no
// other CSVs remain pending.
export const deleteLegacyExports = async (
    files: LegacyExportFiles
): Promise<LegacyExportDeleteResult> => {
    const result = await deleteLegacyExportPaths([
        ...files.config,
        ...files.csv
    ]);
    if (result.remaining.length === 0 && files.otherCsv.length === 0) {
        await markLegacyExportCleanupDone();
    }
    return result;
};

const stagedName = (name: string) =>
    name.replace(/[\u0000-\u001f\u007f#?%*:"<>|/\\]/g, '_');

// Stages copies of the given paths in a dedicated subdir of the app-private
// share cache and opens the system share sheet without deleting originals.
// Removes the staging subdir immediately if staging/share fails or the user
// dismisses the sheet without sharing; keeps it for the TTL sweep on
// handoff so the receiving app can finish reading.
export const shareLegacyExportPaths = async (
    paths: string[]
): Promise<LegacyExportShareResult> => {
    if (paths.length === 0) {
        return { shared: false, failed: false };
    }
    // Loaded lazily, as in shareCsvFiles: this module is in the
    // SettingsStore graph via the startup migration
    const Share = require('react-native-share').default;
    let dir: string | undefined;
    try {
        await sweepStaleShareStaging();
        dir = await createShareStagingDir();
        const names = dedupeFileNames(
            paths.map((path) => stagedName(path.split('/').pop() || 'export'))
        );
        const staged: string[] = [];
        for (let i = 0; i < paths.length; i++) {
            const dest = `${dir}/${names[i]}`;
            await RNFS.copyFile(paths[i], dest);
            staged.push(dest);
        }
        // With failOnCancel: false a closed sheet resolves with success
        // false, so only a real failure rejects
        const result = await Share.open({
            urls: staged.map((path) => `file://${path}`),
            failOnCancel: false
        });
        if (!result?.success) {
            await removeShareStagingDir(dir);
            return { shared: false, failed: false };
        }
        return { shared: true, failed: false };
    } catch (e) {
        console.warn('Legacy export files not shared:', e);
        if (dir) await removeShareStagingDir(dir);
        return { shared: false, failed: true };
    }
};

// Shares confidently identified ZEUS exports staged in app-private cache,
// then deletes the originals and verifies they are gone. Returns false,
// keeping cleanup pending, when staging or sharing fails, the user cancels,
// or deleting any original fails (showing an error naming the failed step).
export const shareLegacyExports = async (
    files: LegacyExportFiles
): Promise<boolean> => {
    const sources = [...files.config, ...files.csv];
    const { shared, failed } = await shareLegacyExportPaths(sources);
    if (failed) {
        Alert.alert(
            localeString('general.error'),
            localeString('views.Wallet.legacyExports.shareFailed')
        );
        return false;
    }
    if (!shared) {
        return false;
    }
    const { remaining } = await deleteLegacyExports(files);
    if (remaining.length > 0) {
        Alert.alert(
            localeString('general.error'),
            localeString('views.Wallet.legacyExports.shareDeleteFailed')
        );
        return false;
    }
    return true;
};

// The parts of SettingsStore the prompt checks. Typed here instead of
// imported: this module is in the SettingsStore graph via the startup
// migration.
export interface LegacyExportPromptSession {
    loginRequired: () => unknown;
    posViewActive: () => unknown;
}

// One prompt per launch; Not now (or a cancelled share) asks again on the
// next launch, so no file is lost without an explicit choice.
let promptedThisSession = false;

export const resetLegacyExportPromptSession = () => {
    promptedThisSession = false;
    checkedThisSession = false;
};

// Called by Wallet at the end of its startup path and by the Lockscreen (or
// protectedNavigation, without a login method) when the user leaves the POS
// till for the wallet, which does not rerun that path. Never shown over the
// Lockscreen or the till: a call made there does not use up this launch's
// prompt, so a later exit from POS still shows it.
export const promptLegacyExportCleanup = async (
    session: LegacyExportPromptSession
): Promise<void> => {
    if (Platform.OS !== 'ios' || promptedThisSession) return;
    if (session.loginRequired() || session.posViewActive()) return;
    promptedThisSession = true;

    let files: LegacyExportFiles | null;
    try {
        files = await getPendingLegacyExports();
    } catch (e) {
        console.warn('Error checking legacy export files:', e);
        return;
    }
    if (!files) return;

    const pending = files;
    const configs = pending.config.length;
    const csvs = pending.csv.length;
    const otherCsvs = pending.otherCsv.length;
    const identified = identifiedCount(pending);

    // The alert is a native window above the app, so if the app locks while
    // it is up, the Lockscreen opens underneath it and the buttons stay
    // pressable. A press while locked does what Not now does.
    const unlockedAtPress = () => !session.loginRequired();

    // When other CSVs (e.g. custom-named exports) are present, send the
    // user to the selection screen instead of offering bulk deletion.
    if (otherCsvs > 0) {
        let message: string;
        if (identified === 0) {
            message = localeString(
                otherCsvs === 1
                    ? 'views.Wallet.legacyExports.otherCsvMessageSingular'
                    : 'views.Wallet.legacyExports.otherCsvMessage',
                {
                    otherCsvs: localeString(
                        otherCsvs === 1
                            ? 'views.Wallet.legacyExports.otherCsvsSingular'
                            : 'views.Wallet.legacyExports.otherCsvs',
                        { count: otherCsvs }
                    )
                }
            );
        } else {
            const total = totalLegacyExportFiles(pending);
            message = localeString('views.Wallet.legacyExports.mixedMessage', {
                files: localeString(
                    total === 1
                        ? 'views.Wallet.legacyExports.filesSingular'
                        : 'views.Wallet.legacyExports.files',
                    { count: total }
                ),
                configs: localeString(
                    configs === 1
                        ? 'views.Wallet.legacyExports.configsSingular'
                        : 'views.Wallet.legacyExports.configs',
                    { count: configs }
                ),
                csvs: localeString(
                    csvs === 1
                        ? 'views.Wallet.legacyExports.csvsSingular'
                        : 'views.Wallet.legacyExports.csvs',
                    { count: csvs }
                ),
                otherCsvs: localeString(
                    otherCsvs === 1
                        ? 'views.Wallet.legacyExports.otherCsvsSingular'
                        : 'views.Wallet.legacyExports.otherCsvs',
                    { count: otherCsvs }
                )
            });
            if (configs > 0) {
                message += `\n\n${localeString(
                    'views.Wallet.legacyExports.configWarning'
                )}`;
            }
        }

        const buttons: Array<{
            text: string;
            style?: 'default' | 'cancel' | 'destructive';
            onPress?: () => Promise<void> | void;
        }> = [
            {
                text: localeString('views.Wallet.legacyExports.reviewFiles'),
                onPress: () => {
                    if (!unlockedAtPress()) return;
                    const NavigationService =
                        require('../NavigationService').default;
                    NavigationService.navigate('LegacyExports');
                }
            }
        ];

        if (identified === 0) {
            buttons.push({
                text: localeString('views.Wallet.legacyExports.dontAskAgain'),
                onPress: async () => {
                    if (!unlockedAtPress()) return;
                    await markLegacyExportCleanupDone();
                }
            });
        }

        buttons.push({
            text: localeString('views.Wallet.legacyExports.notNow'),
            style: 'cancel'
        });

        Alert.alert(
            localeString('views.Wallet.legacyExports.title'),
            message,
            buttons,
            { cancelable: false }
        );
        return;
    }

    const total = identified;
    // literal keys, so check-locales can find them
    let message = localeString(
        total === 1
            ? 'views.Wallet.legacyExports.messageSingular'
            : 'views.Wallet.legacyExports.message',
        {
            files: localeString(
                total === 1
                    ? 'views.Wallet.legacyExports.filesSingular'
                    : 'views.Wallet.legacyExports.files',
                { count: total }
            ),
            configs: localeString(
                configs === 1
                    ? 'views.Wallet.legacyExports.configsSingular'
                    : 'views.Wallet.legacyExports.configs',
                { count: configs }
            ),
            csvs: localeString(
                csvs === 1
                    ? 'views.Wallet.legacyExports.csvsSingular'
                    : 'views.Wallet.legacyExports.csvs',
                { count: csvs }
            )
        }
    );
    if (configs > 0) {
        message += `\n\n${localeString(
            'views.Wallet.legacyExports.configWarning'
        )}`;
    }

    // iOS lists three or more actions top to bottom in this order, except
    // that the cancel action always goes last, so this shows Share, Delete,
    // Not now
    Alert.alert(
        localeString('views.Wallet.legacyExports.title'),
        message,
        [
            {
                text: localeString('general.share'),
                onPress: async () => {
                    if (!unlockedAtPress()) return;
                    await shareLegacyExports(pending);
                }
            },
            {
                text: localeString('general.delete'),
                style: 'destructive',
                onPress: async () => {
                    if (!unlockedAtPress()) return;
                    const { remaining } = await deleteLegacyExports(pending);
                    if (remaining.length > 0) {
                        Alert.alert(
                            localeString('general.error'),
                            localeString(
                                'views.Wallet.legacyExports.deleteFailed'
                            )
                        );
                    }
                }
            },
            {
                text: localeString('views.Wallet.legacyExports.notNow'),
                style: 'cancel'
            }
        ],
        { cancelable: false }
    );
};
