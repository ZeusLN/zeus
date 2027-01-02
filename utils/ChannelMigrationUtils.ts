import { Alert, Platform } from 'react-native';
import RNFS from 'react-native-fs';
import Share from 'react-native-share';
import RNRestart from 'react-native-restart';
import ReactNativeBlobUtil from 'react-native-blob-util';

import { localeString } from './LocaleUtils';
import { stopLnd } from './LndMobileUtils';
import { networkFetch } from './NetworkUtils';
import BackendUtils from './BackendUtils';
import DateTimeUtils from './DateTimeUtils';
import {
    authChallengeRequestBody,
    isValidAuthChallenge,
    OLYMPUS_AUTH_TAG
} from './AuthChallengeUtils';
import { signMessageNodePubkey } from '../lndmobile/wallet';
import Base64Utils from './Base64Utils';
import { isReservedSigningMessage } from './LnurlAuthUtils';
import { IN_APP_RESTART } from './InAppRestartUtils';
import { sleep } from './SleepUtils';
import { duringShareSheet } from './BackgroundLockUtils';
import { zipFolder, unzipFile, encryptFile, decryptFile } from './ZipUtils';
import {
    channelExportStagingPath,
    purgeChannelExportStaging
} from './ChannelExportStagingUtils';

import { BACKUPS_HOST } from '../stores/ChannelBackupStore';
import { settingsStore } from '../stores/Stores';

import Storage from '../storage';

export const CHANNEL_MIGRATION_ACTIVE = 'channel_migration_active';

/**
 * The lndDirs of all wallets that are locked after a channel export. Records
 * written by versions that could lock only one wallet hold a single lndDir.
 */
const getMigrationLockedDirs = async (): Promise<string[]> => {
    const stored = await Storage.getItem(CHANNEL_MIGRATION_ACTIVE);
    if (!stored) return [];
    try {
        const migrationData = JSON.parse(stored);
        if (!migrationData?.migrationStatus) return [];
        if (Array.isArray(migrationData.lndDirs)) return migrationData.lndDirs;
        return migrationData.lndDir ? [migrationData.lndDir] : [];
    } catch (e) {
        console.error('Failed to parse migration data:', e);
        return [];
    }
};

// lndDir repeats the last entry of lndDirs so that older app versions, which
// only read lndDir, still lock the most recently exported wallet
const setMigrationLockedDirs = async (lndDirs: string[]): Promise<void> => {
    if (lndDirs.length === 0) {
        await Storage.removeItem(CHANNEL_MIGRATION_ACTIVE);
        return;
    }
    await Storage.setItem(
        CHANNEL_MIGRATION_ACTIVE,
        JSON.stringify({
            migrationStatus: true,
            lndDir: lndDirs[lndDirs.length - 1],
            lndDirs
        })
    );
};

const lockWalletForMigration = async (lndDir: string): Promise<void> => {
    const otherDirs = (await getMigrationLockedDirs()).filter(
        (dir) => dir !== lndDir
    );
    await setMigrationLockedDirs([...otherDirs, lndDir]);
};

export const unlockWalletFromMigration = async (
    lndDir: string
): Promise<void> => {
    const otherDirs = (await getMigrationLockedDirs()).filter(
        (dir) => dir !== lndDir
    );
    await setMigrationLockedDirs(otherDirs);
};

const VALID_CHANNEL_DB_EXTENSIONS = ['.zip'];

/**
 * uploadChannelBackupToOlympus adds this file to the archive next to the
 * graph directory's files, so it is inside the encrypted payload and the
 * server cannot change it. It records when the backup was made:
 * { "version": 1, "created_at": <ms since epoch> }. Older app versions
 * that restore such a backup unzip it into the graph directory, where lnd
 * ignores it.
 */
export const BACKUP_METADATA_FILE = 'zeus-backup-metadata.json';
const BACKUP_METADATA_VERSION = 1;

/**
 * Reads the creation time the app sealed into an unpacked backup. Returns
 * null for a backup without the file (made before it was added) or with
 * one this version cannot read.
 */
const readSealedBackupDate = async (
    unpackedDir: string
): Promise<number | null> => {
    const path = `${unpackedDir}/${BACKUP_METADATA_FILE}`;
    try {
        if (!(await RNFS.exists(path))) return null;
        const metadata = JSON.parse(await RNFS.readFile(path, 'utf8'));
        const createdAt = metadata?.created_at;
        if (
            metadata?.version !== BACKUP_METADATA_VERSION ||
            typeof createdAt !== 'number' ||
            !Number.isFinite(createdAt) ||
            createdAt <= 0
        ) {
            return null;
        }
        return createdAt;
    } catch (e) {
        console.error('Failed to read the backup metadata:', e);
        return null;
    }
};

// The channel backup upload and download carry the whole encrypted LND data
// directory as base64. Over Tor the request timeout is a deadline for the
// entire transfer, and the default 60 s is too short for a large one.
export const CHANNEL_BACKUP_TRANSFER_TIMEOUT_MS = 15 * 60 * 1000;

const getGraphDir = (lndDir: string, isTestnet: boolean): string => {
    const network = isTestnet ? 'testnet' : 'mainnet';
    const rootPath = Platform.select({
        android: RNFS.DocumentDirectoryPath,
        ios: `${RNFS.LibraryDirectoryPath}/Application Support`
    });
    return `${rootPath}/${lndDir}/data/graph/${network}`;
};

/**
 * Checks whether graph data exists on disk, so export can be offered
 * even when the node isn't running. Note this can't distinguish
 * whether the node ever had channels: lnd creates the graph DB files
 * on first start.
 */
export const graphDataExists = async (
    lndDir: string,
    isTestnet: boolean
): Promise<boolean> => {
    try {
        const graphDir = getGraphDir(lndDir, isTestnet);
        if (!(await RNFS.exists(graphDir))) return false;
        const entries = await RNFS.readDir(graphDir);
        return entries.length > 0;
    } catch (e) {
        console.error('Failed to check for graph data on disk:', e);
        return false;
    }
};

const stopLndSafely = async (): Promise<void> => {
    try {
        await stopLnd();
        await sleep(5000);
    } catch (e: any) {
        if (e?.message?.includes?.('closed')) return;
        throw e;
    }
};

// Best-effort removal of temporary files a flow created in the cache
// dir. Errors are ignored so they never replace the flow's own error.
const removeStagingFiles = async (paths: string[]): Promise<void> => {
    for (const path of paths) {
        try {
            if (await RNFS.exists(path)) await RNFS.unlink(path);
        } catch (e) {}
    }
};

// Copies of the channel database that the import and Olympus flows stage in
// app cache, plus exports older builds staged there before the export moved
// to its own swept dir (ChannelExportStagingUtils). Matched by prefix
// because the Olympus and export names embed a timestamp.
const CHANNEL_DB_STAGING_PREFIXES = [
    'zeus-import-temp',
    'zeus-olympus-backup-',
    'zeus-olympus-restore-',
    'zeus-lnd-'
];

/**
 * Deletes every channel database copy staged in app cache, including a
 * backup that was picked but never imported. Never throws.
 */
export const purgeChannelDbStagingFiles = async (): Promise<void> => {
    let entries: RNFS.ReadDirItem[];
    try {
        entries = await RNFS.readDir(RNFS.CachesDirectoryPath);
    } catch (e) {
        console.warn('Failed to list app cache for staged channel data:', e);
        return;
    }

    for (const entry of entries) {
        if (
            !CHANNEL_DB_STAGING_PREFIXES.some((prefix) =>
                entry.name.startsWith(prefix)
            )
        ) {
            continue;
        }
        try {
            await RNFS.unlink(entry.path);
        } catch (e) {
            console.warn('Failed to delete staged channel data:', e);
        }
    }
};

const resolveToLocalPath = async (uri: string): Promise<string> => {
    const ext = uri.toLowerCase().endsWith('.db') ? '.db' : '.zip';
    const tempPath = `${RNFS.CachesDirectoryPath}/zeus-import-temp${ext}`;

    if (Platform.OS === 'android' && uri.startsWith('content://')) {
        await RNFS.copyFile(uri, tempPath);
        return tempPath;
    }

    if (Platform.OS === 'ios') {
        let filePath = uri;
        if (filePath.startsWith('file://')) {
            filePath = decodeURIComponent(filePath.replace('file://', ''));
        }
        if (await RNFS.exists(filePath)) {
            if (await RNFS.exists(tempPath)) {
                await RNFS.unlink(tempPath);
            }
            await RNFS.copyFile(filePath, tempPath);
            return tempPath;
        }

        if (await RNFS.exists(tempPath)) {
            return tempPath;
        }

        return filePath;
    }

    return uri;
};

/**
 * lnd opens only the channel database of its configured backend
 * (channel.db for bolt, channel.sqlite for SQLite) and creates an empty
 * one when that file is missing. Check that the unzipped backup provided
 * it with data in it, so a backup of the other type, one with no database,
 * or an archive the unzip could not read is reported as an error instead
 * of a restore with no channels. The files in the directory are removed
 * before throwing: importChannelDb empties the graph directory before it
 * unzips and restoreChannelBackupFromOlympus unzips to a new staging
 * directory, so these are the files the unzip wrote.
 */
const assertChannelDbRestored = async (
    graphDir: string,
    isSqlite: boolean
): Promise<void> => {
    const file = isSqlite ? 'channel.sqlite' : 'channel.db';
    const otherFile = isSqlite ? 'channel.db' : 'channel.sqlite';
    const entries = await RNFS.readDir(graphDir);
    const hasData = (name: string): boolean =>
        entries.some(
            (item) =>
                item.isFile() && item.name === name && Number(item.size) > 0
        );
    if (hasData(file)) return;

    for (const item of entries) {
        if (item.isFile()) await RNFS.unlink(item.path).catch(() => {});
    }
    if (hasData(otherFile)) {
        throw new Error(
            localeString('views.Tools.migration.import.databaseMismatch', {
                backupType: isSqlite ? 'Bolt' : 'SQLite',
                selectedType: isSqlite ? 'SQLite' : 'Bolt'
            })
        );
    }
    throw new Error(
        localeString('views.Tools.migration.import.databaseMissing', { file })
    );
};

/**
 * Validates a channel backup file before import
 * Checks extension, file existence, and non-empty size
 */
export const validateChannelBackupFile = async (
    fileUri: string,
    fileName: string
): Promise<{ valid: boolean; error?: string }> => {
    const lowerFileName = fileName.toLowerCase();
    const hasValidExtension = VALID_CHANNEL_DB_EXTENSIONS.some((ext) =>
        lowerFileName.endsWith(ext)
    );

    if (!hasValidExtension) {
        return {
            valid: false,
            error: localeString('views.Tools.migration.import.invalidExtension')
        };
    }

    try {
        const localPath = await resolveToLocalPath(fileUri);
        const stat = await RNFS.stat(localPath);
        if (!stat.size || stat.size === 0) {
            return {
                valid: false,
                error: localeString('views.Tools.migration.import.emptyFile')
            };
        }
    } catch (e) {
        return {
            valid: false,
            error: localeString('views.Tools.migration.import.fileNotFound')
        };
    }

    return { valid: true };
};

/**
 * Uploads the graph data to Olympus
 */
export const uploadChannelBackupToOlympus = async (
    lndDir: string,
    isTestnet: boolean,
    pubkey: string,
    seedArray: string,
    setStatus?: (message: string | null) => void
) => {
    try {
        if (setStatus)
            setStatus(
                localeString('views.Tools.migration.export.authenticating')
            );

        const graphDir = getGraphDir(lndDir, isTestnet);

        if (!(await RNFS.exists(graphDir))) {
            Alert.alert(
                localeString('general.error'),
                localeString('views.Tools.migration.export.dbNotFound')
            );
            if (setStatus) setStatus(null);
            return;
        }

        // 1. Authentication for status to check for existing backup
        console.log('Authenticating for status check...');
        const statusAuthResponse = await networkFetch({
            method: 'post',
            url: `${BACKUPS_HOST}/api/auth/v2`,
            headers: { 'Content-Type': 'application/json' },
            body: authChallengeRequestBody(pubkey),
            enableTor: settingsStore.enableTor
        });

        if (statusAuthResponse.info().status !== 200) {
            throw new Error('Authentication failed');
        }

        const statusAuth = statusAuthResponse.json();
        if (
            !statusAuth.success ||
            !isValidAuthChallenge(statusAuth.verification, OLYMPUS_AUTH_TAG)
        )
            throw new Error('Invalid auth response');

        console.log('Signing status challenge...');
        const statusSignData = await BackendUtils.signMessage(
            statusAuth.verification
        );
        const statusSignature =
            statusSignData.zbase || statusSignData.signature;

        if (setStatus)
            setStatus(
                localeString('views.Tools.migration.export.checkingStatus')
            );
        console.log('Checking backup status...');
        const statusResponse = await networkFetch({
            method: 'post',
            url: `${BACKUPS_HOST}/api/status`,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                pubkey,
                signature: statusSignature,
                message: statusAuth.verification
            }),
            enableTor: settingsStore.enableTor
        });

        if (statusResponse.info().status !== 200) {
            throw new Error('Status check failed');
        }

        const statusJson = statusResponse.json();
        if (!statusJson.success)
            throw new Error(statusJson.error || 'Status check failed');

        const last_backup_at = statusJson.last_backup_at;

        const proceedToUpload = async () => {
            const stagingPaths: string[] = [];
            try {
                if (setStatus)
                    setStatus(
                        localeString(
                            'views.Tools.migration.export.authenticating'
                        )
                    );
                console.log('Authenticating for uploading backup...');
                const uploadAuthResponse = await networkFetch({
                    method: 'post',
                    url: `${BACKUPS_HOST}/api/auth/v2`,
                    headers: { 'Content-Type': 'application/json' },
                    body: authChallengeRequestBody(pubkey),
                    enableTor: settingsStore.enableTor
                });

                if (uploadAuthResponse.info().status !== 200) {
                    throw new Error('Authentication failed');
                }

                const uploadAuth = uploadAuthResponse.json();
                if (
                    !uploadAuth.success ||
                    !isValidAuthChallenge(
                        uploadAuth.verification,
                        OLYMPUS_AUTH_TAG
                    )
                )
                    throw new Error('Invalid auth response');

                console.log('Signing upload challenge...');
                const uploadSignData = await BackendUtils.signMessage(
                    uploadAuth.verification
                );
                const uploadSignature =
                    uploadSignData.zbase || uploadSignData.signature;

                if (setStatus)
                    setStatus(
                        localeString('views.Tools.migration.export.stoppingLnd')
                    );
                try {
                    await stopLndSafely();
                } catch (e: any) {
                    console.error('Failed to stop LND:', e.message);
                    if (setStatus) setStatus(null);
                    Alert.alert(
                        localeString('general.error'),
                        localeString(
                            'views.Tools.migration.export.failedToStopLnd'
                        )
                    );
                    return;
                }

                if (setStatus)
                    setStatus(
                        localeString(
                            'views.Tools.migration.export.zippingBackup'
                        )
                    );
                const timestamp = Date.now();
                const stagingDir = `${RNFS.CachesDirectoryPath}/zeus-olympus-backup-${timestamp}`;
                const tempZipPath = `${stagingDir}.zip`;
                const tempEncPath = `${stagingDir}.enc`;
                stagingPaths.push(stagingDir, tempZipPath, tempEncPath);

                // Zip a copy of the graph directory with the metadata file
                // added, so nothing is written to lnd's directory
                await RNFS.mkdir(stagingDir);
                for (const item of await RNFS.readDir(graphDir)) {
                    // An older app version that restored a backup with
                    // metadata left the file here; the new one replaces it
                    if (item.isFile() && item.name !== BACKUP_METADATA_FILE) {
                        await RNFS.copyFile(
                            item.path,
                            `${stagingDir}/${item.name}`
                        );
                    }
                }
                await RNFS.writeFile(
                    `${stagingDir}/${BACKUP_METADATA_FILE}`,
                    JSON.stringify({
                        version: BACKUP_METADATA_VERSION,
                        created_at: Date.now()
                    }),
                    'utf8'
                );
                await zipFolder(stagingDir, tempZipPath);
                await RNFS.unlink(stagingDir);

                if (setStatus)
                    setStatus(
                        localeString('views.Tools.migration.export.encrypting')
                    );
                await encryptFile(tempZipPath, tempEncPath, seedArray);
                await RNFS.unlink(tempZipPath);

                const encryptedBase64 = await ReactNativeBlobUtil.fs.readFile(
                    tempEncPath,
                    'base64'
                );
                await RNFS.unlink(tempEncPath);

                // upload to the server
                if (setStatus)
                    setStatus(
                        localeString('views.Tools.migration.export.uploading')
                    );
                console.log('Uploading encrypted backup...');
                const backupResponse = await networkFetch({
                    method: 'post',
                    url: `${BACKUPS_HOST}/api/channels-backup`,
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        pubkey,
                        message: uploadAuth.verification,
                        signature: uploadSignature,
                        backup: encryptedBase64
                    }),
                    enableTor: settingsStore.enableTor,
                    timeoutMs: CHANNEL_BACKUP_TRANSFER_TIMEOUT_MS
                });

                const status = backupResponse.info().status;
                if (status === 413) {
                    throw new Error('Backup too large for server');
                }

                let json;
                try {
                    json = backupResponse.json();
                } catch (e) {
                    throw new Error(
                        `Server returned non-JSON response (HTTP ${status})`
                    );
                }
                console.log('Upload response:', json);

                if (setStatus) setStatus(null);

                if (status === 200 && json.success) {
                    await lockWalletForMigration(lndDir);

                    Alert.alert(
                        localeString('views.Tools.migration.export.success'),
                        localeString(
                            'views.Tools.migration.export.success.text'
                        ),
                        [
                            {
                                text: localeString('views.Wallet.restart'),
                                onPress: () => RNRestart.Restart(IN_APP_RESTART)
                            }
                        ],
                        { cancelable: false }
                    );
                } else {
                    Alert.alert(
                        localeString('general.error'),
                        json.error ||
                            localeString(
                                'views.Tools.migration.export.failedToUpload'
                            ),
                        [
                            {
                                text: localeString('views.Wallet.restart'),
                                onPress: () => RNRestart.Restart(IN_APP_RESTART)
                            }
                        ],
                        { cancelable: false }
                    );
                }
            } catch (e) {
                console.error('Upload failed:', e);
                if (setStatus) setStatus(null);
                Alert.alert(
                    localeString('general.error'),
                    localeString('views.Tools.migration.export.failedToUpload'),
                    [
                        {
                            text: localeString('views.Wallet.restart'),
                            onPress: () => RNRestart.Restart(IN_APP_RESTART)
                        }
                    ],
                    { cancelable: false }
                );
            } finally {
                await removeStagingFiles(stagingPaths);
            }
        };

        if (last_backup_at) {
            const dateStr = DateTimeUtils.formatDateTime(last_backup_at);

            Alert.alert(
                localeString(
                    'views.Tools.migration.export.existingBackupFound'
                ),
                localeString('views.Tools.migration.export.replaceBackup', {
                    date: dateStr
                }),
                [
                    {
                        text: localeString('general.cancel'),
                        style: 'cancel',
                        onPress: () => {
                            if (setStatus) setStatus(null);
                        }
                    },
                    {
                        text: localeString(
                            'views.Tools.migration.export.replace'
                        ),
                        style: 'destructive',
                        onPress: proceedToUpload
                    }
                ]
            );
        } else {
            await proceedToUpload();
        }
    } catch (error) {
        console.error(error);
        if (setStatus) setStatus(null);
        Alert.alert(
            localeString('general.error'),
            localeString('views.Tools.migration.export.failedToUpload')
        );
    }
};

/**
 * Signs an Olympus auth challenge with the node key. The restore flow calls
 * lndmobile directly, so it does not go through the reserved-phrase check in
 * BackendUtils.signMessage and has to apply it here.
 */
const signOlympusChallenge = async (challenge: string) => {
    if (isReservedSigningMessage(challenge)) {
        throw new Error(
            'Refusing to sign the LNURL-auth key derivation phrase'
        );
    }
    return await signMessageNodePubkey(Base64Utils.utf8ToBytes(challenge));
};

/**
 * Downloads and restores the graph data from Olympus
 */
export const restoreChannelBackupFromOlympus = async (
    lndDir: string,
    isTestnet: boolean,
    pubkey: string,
    seedArray: string,
    isSqlite: boolean
): Promise<boolean> => {
    const stagingPaths: string[] = [];
    try {
        // 1. Authentication for status to check for existing backup
        console.log('Authenticating for status check...');
        const statusAuthResponse = await networkFetch({
            method: 'post',
            url: `${BACKUPS_HOST}/api/auth/v2`,
            headers: { 'Content-Type': 'application/json' },
            body: authChallengeRequestBody(pubkey),
            enableTor: settingsStore.enableTor
        });

        if (statusAuthResponse.info().status !== 200) {
            throw new Error('Authentication failed');
        }

        const statusAuth = statusAuthResponse.json();
        if (
            !statusAuth.success ||
            !isValidAuthChallenge(statusAuth.verification, OLYMPUS_AUTH_TAG)
        )
            throw new Error('Invalid auth response');

        console.log('Signing status challenge...');
        const statusSignData = await signOlympusChallenge(
            statusAuth.verification
        );
        const statusSignature = statusSignData.signature;

        console.log('Checking backup status...');
        const statusResponse = await networkFetch({
            method: 'post',
            url: `${BACKUPS_HOST}/api/status`,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                pubkey,
                signature: statusSignature,
                message: statusAuth.verification
            }),
            enableTor: settingsStore.enableTor
        });

        if (statusResponse.info().status !== 200) {
            throw new Error('Status check failed');
        }

        const statusJson = statusResponse.json();
        if (!statusJson.success)
            throw new Error(statusJson.error || 'Status check failed');

        const last_backup_at = statusJson.last_backup_at;

        if (!last_backup_at) {
            await new Promise<void>((resolve) => {
                Alert.alert(
                    localeString('general.error'),
                    localeString(
                        'views.Tools.migration.import.noBackupFoundOlympus'
                    ),
                    [
                        {
                            text: localeString(
                                'views.Tools.migration.import.noBackup'
                            ),
                            onPress: () => resolve()
                        }
                    ],
                    { cancelable: false }
                );
            });
            return false;
        }

        // 2. Authenticatication for restoring backup
        console.log('Authenticating for restore...');
        const restoreAuthResponse = await networkFetch({
            method: 'post',
            url: `${BACKUPS_HOST}/api/auth/v2`,
            headers: { 'Content-Type': 'application/json' },
            body: authChallengeRequestBody(pubkey),
            enableTor: settingsStore.enableTor
        });

        if (restoreAuthResponse.info().status !== 200) {
            throw new Error('Authentication failed');
        }

        const restoreAuth = restoreAuthResponse.json();
        if (
            !restoreAuth.success ||
            !isValidAuthChallenge(restoreAuth.verification, OLYMPUS_AUTH_TAG)
        )
            throw new Error('Invalid auth response');

        console.log('Signing restore challenge...');
        const restoreSignData = await signOlympusChallenge(
            restoreAuth.verification
        );
        const restoreSignature = restoreSignData.signature;

        // 3. Download the encrypted backup. It is downloaded once and
        // unpacked before the user is asked, so the date in the prompt is
        // the one sealed in the backup that gets installed.
        console.log('Downloading encrypted backup...');
        const timestamp = Date.now();
        const stagingDir = `${RNFS.CachesDirectoryPath}/zeus-olympus-restore-${timestamp}`;
        const tempEncPath = `${stagingDir}.enc`;
        const tempZipPath = `${stagingDir}.zip`;

        const restoreResponse = await networkFetch({
            method: 'post',
            url: `${BACKUPS_HOST}/api/restore-channels`,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                pubkey,
                message: restoreAuth.verification,
                signature: restoreSignature
            }),
            enableTor: settingsStore.enableTor,
            timeoutMs: CHANNEL_BACKUP_TRANSFER_TIMEOUT_MS
        });

        const restoreStatus = restoreResponse.info().status;
        if (restoreStatus !== 200) {
            let errorMsg = 'Download failed';
            try {
                const errorJson = restoreResponse.json();
                if (errorJson.error) errorMsg = errorJson.error;
            } catch (e) {}
            throw new Error(errorMsg);
        }

        // The server stores and returns the backup as a base64 string
        // (it was uploaded as base64 inside a JSON body). Decode it
        // back to raw binary before decrypting.
        const encryptedBase64Response = await restoreResponse.text();
        stagingPaths.push(tempEncPath, tempZipPath, stagingDir);
        await ReactNativeBlobUtil.fs.writeFile(
            tempEncPath,
            encryptedBase64Response,
            'base64'
        );

        // 4. Decrypt the payload and unpack it to the staging directory
        console.log('Decrypting backup...');
        await decryptFile(tempEncPath, tempZipPath, seedArray);
        await RNFS.unlink(tempEncPath);

        await RNFS.mkdir(stagingDir);
        await unzipFile(tempZipPath, stagingDir);
        // The finally block tries again if this fails
        await removeStagingFiles([tempZipPath]);
        await assertChannelDbRestored(stagingDir, isSqlite);

        // Backups made before the metadata file was added have no sealed
        // date, so the prompt shows the server's date and says so
        const sealedDate = await readSealedBackupDate(stagingDir);
        const userConfirmed = await new Promise<boolean>((resolve) => {
            const message =
                sealedDate !== null
                    ? localeString(
                          'views.Tools.migration.import.backupFoundMessage',
                          { date: DateTimeUtils.formatDateTime(sealedDate) }
                      )
                    : localeString(
                          'views.Tools.migration.import.backupFoundMessageUnverified',
                          { date: DateTimeUtils.formatDateTime(last_backup_at) }
                      );
            Alert.alert(
                localeString('views.Tools.migration.export.backupFound'),
                message,
                [
                    {
                        text: localeString('general.cancel'),
                        style: 'cancel',
                        onPress: () => resolve(false)
                    },
                    {
                        text: localeString(
                            'views.Settings.EmbeddedNode.restoreChannelBackups.restore'
                        ),
                        onPress: () => resolve(true)
                    }
                ],
                { cancelable: false }
            );
        });

        if (!userConfirmed) {
            return false;
        }

        const MAX_RECOVERY_WAIT_ATTEMPTS = 60;
        for (let attempt = 1; ; attempt++) {
            try {
                await stopLnd();
                await sleep(5000);
                break;
            } catch (e: any) {
                if (e?.message?.includes?.('closed')) break;
                if (e?.message?.includes?.('wallet recovery in progress')) {
                    if (attempt >= MAX_RECOVERY_WAIT_ATTEMPTS) {
                        throw new Error(
                            localeString(
                                'views.Tools.migration.export.failedToStopLnd'
                            )
                        );
                    }
                    console.log(
                        `Wallet recovery in progress, waiting 5s (attempt ${attempt}/${MAX_RECOVERY_WAIT_ATTEMPTS})...`
                    );
                    await sleep(5000);
                    continue;
                }
                throw new Error(
                    localeString('views.Tools.migration.export.failedToStopLnd')
                );
            }
        }

        const destFolder = getGraphDir(lndDir, isTestnet);

        if (!(await RNFS.exists(destFolder))) {
            await RNFS.mkdir(destFolder);
        }

        // A file left behind here could be read by lnd in place of the
        // backup's database, so a failed clear fails the restore
        const existing = await RNFS.readDir(destFolder);
        for (const item of existing) {
            if (item.isFile()) await RNFS.unlink(item.path);
        }

        // 5. Install the files unpacked above
        const installed: string[] = [];
        try {
            for (const item of await RNFS.readDir(stagingDir)) {
                if (!item.isFile() || item.name === BACKUP_METADATA_FILE)
                    continue;
                const destPath = `${destFolder}/${item.name}`;
                await RNFS.moveFile(item.path, destPath);
                installed.push(destPath);
            }
        } catch (e) {
            // Do not leave part of the backup for lnd to open
            await removeStagingFiles(installed);
            throw e;
        }

        return true;
    } catch (error: any) {
        console.error('Restore Flow Failed', error);
        throw error;
    } finally {
        await removeStagingFiles(stagingPaths);
    }
};

/**
 * Exports the graph data as a .zip file
 * On Android, saves directly to Downloads; on iOS, opens share sheet
 */
export const exportChannelDb = async (
    lndDir: string,
    isTestnet: boolean,
    setStatus?: (message: string | null) => void
) => {
    let handedOff = false;
    try {
        const graphDir = getGraphDir(lndDir, isTestnet);

        if (!(await RNFS.exists(graphDir))) {
            Alert.alert(
                localeString('general.error'),
                localeString('views.Tools.migration.databaseNotFound')
            );
            if (setStatus) setStatus(null);
            return;
        }

        if (setStatus)
            setStatus(localeString('views.Tools.migration.export.stoppingLnd'));
        try {
            await stopLndSafely();
        } catch (e: any) {
            console.error('Failed to stop LND:', e.message);
            if (setStatus) setStatus(null);
            Alert.alert(
                localeString('general.error'),
                localeString('views.Tools.migration.export.failedToStopLnd')
            );
            return;
        }

        const network = isTestnet ? 'testnet' : 'mainnet';
        const backupFileName = `zeus-lnd-${network}-${Date.now()}.zip`;

        // Stage in app-private cache on both platforms, sweeping whatever the
        // previous attempt left behind rather than unlinking per file. iOS
        // used to stage in the Files-visible Documents directory, where the
        // backup was swept into iCloud/iTunes backups and outlived an
        // interrupted export forever.
        await purgeChannelExportStaging();
        const stagingDir = channelExportStagingPath();
        await RNFS.mkdir(stagingDir);
        const stagingPath = `${stagingDir}/${backupFileName}`;

        if (setStatus)
            setStatus(
                localeString('views.Tools.migration.export.zippingBackup')
            );
        await zipFolder(graphDir, stagingPath);

        if (setStatus)
            setStatus(localeString('views.Tools.migration.export.savingFile'));

        const finishExport = async () => {
            if (setStatus) setStatus(null);
            await lockWalletForMigration(lndDir);
            Alert.alert(
                localeString('views.Tools.migration.export.success'),
                localeString(
                    Platform.OS === 'android'
                        ? 'views.Tools.migration.export.success.text.android'
                        : 'views.Tools.migration.export.success.text'
                ),
                [
                    {
                        text: localeString('views.Wallet.restart'),
                        onPress: () => RNRestart.Restart(IN_APP_RESTART)
                    }
                ],
                { cancelable: false }
            );
        };

        if (Platform.OS === 'android') {
            const downloadPath = `${RNFS.DownloadDirectoryPath}/${backupFileName}`;
            await RNFS.copyFile(stagingPath, downloadPath);
            // Not the share race: copyFile has finished reading by the time
            // it resolves, so the staged copy is safe to drop here
            await purgeChannelExportStaging();
            await finishExport();
            return;
        }

        // Stopping lnd and zipping take long enough for the user to leave
        // the app and for it to lock in the meantime (or to be suspended
        // and only get here once reopened). The share sheet is presented on
        // top of the Lockscreen, so the archive must not be offered to a
        // locked app.
        if (settingsStore.loginRequired()) {
            // Never throws, so a failed delete cannot replace the
            // cancellation notice with the generic export error
            await purgeChannelExportStaging();
            if (setStatus) setStatus(null);
            Alert.alert(
                localeString('views.Tools.migration.export.cancelled'),
                localeString('views.Tools.migration.export.cancelled.text'),
                [
                    {
                        text: localeString('views.Wallet.restart'),
                        onPress: () => RNRestart.Restart(IN_APP_RESTART)
                    }
                ],
                { cancelable: false }
            );
            return;
        }

        // From here the file is out of our hands: a receiving app may read
        // it after Share.open settles, so the outer catch must not sweep it
        handedOff = true;

        try {
            const shareResult = await duringShareSheet(() =>
                Share.open({
                    title: localeString('views.Tools.migration.export.title'),
                    url: `file://${stagingPath}`,
                    type: 'application/octet-stream',
                    filename: backupFileName,
                    failOnCancel: false
                })
            );

            const isDismissed =
                shareResult.dismissedAction || shareResult.success === false;

            if (isDismissed) {
                Alert.alert(
                    localeString('views.Tools.migration.export.cancelled'),
                    localeString('views.Tools.migration.export.cancelled.text'),
                    [
                        {
                            text: localeString('views.Wallet.restart'),
                            onPress: () => RNRestart.Restart(IN_APP_RESTART)
                        }
                    ],
                    { cancelable: false }
                );
                return;
            }

            await finishExport();
        } catch (err: any) {
            const errorMsg = err?.message || String(err);
            if (
                errorMsg.includes('User did not share') ||
                errorMsg.includes('cancel')
            ) {
                Alert.alert(
                    localeString('views.Tools.migration.export.cancelled'),
                    localeString('views.Tools.migration.export.cancelled.text'),
                    [
                        {
                            text: localeString('views.Wallet.restart'),
                            onPress: () => RNRestart.Restart(IN_APP_RESTART)
                        }
                    ],
                    { cancelable: false }
                );
                return;
            }

            throw err;
        }
    } catch (error) {
        console.error('Export Failed:', error);
        // Covers a failed or partial zip; skipped once the file has been
        // handed to the share sheet, where a receiver may still be reading
        if (!handedOff) await purgeChannelExportStaging();
        if (setStatus) setStatus(null);
        Alert.alert(
            localeString('general.error'),
            undefined,
            [
                {
                    text: localeString('views.Wallet.restart'),
                    onPress: () => RNRestart.Restart(IN_APP_RESTART)
                }
            ],
            { cancelable: false }
        );
    }
};

/**
 * Prompts the user to export channel backup — either to Olympus (SQLite
 * only, requires a running node) or as a local zip file.
 */
export const handleExportChannels = ({
    isSqlite,
    lndDir,
    isTestnet,
    pubkey,
    seedPhrase,
    canUploadToOlympus,
    setStatus
}: {
    isSqlite: boolean;
    lndDir: string;
    isTestnet: boolean;
    pubkey: string;
    seedPhrase: string;
    // Olympus upload signs auth challenges with the node key,
    // so it's only available while the node is running
    canUploadToOlympus: boolean;
    setStatus: (msg: string | null) => void;
}) => {
    const warningText =
        `${localeString('views.Tools.migration.export.text1')}\n\n` +
        `⚠️ ${localeString('views.Tools.migration.export.text2')}`;

    if (isSqlite && canUploadToOlympus) {
        Alert.alert(
            localeString('views.Tools.migration.export.title'),
            warningText,
            [
                {
                    text: localeString('general.cancel'),
                    style: 'cancel'
                },
                {
                    text: localeString('views.Tools.migration.export.olympus'),
                    style: 'default',
                    onPress: async () => {
                        await uploadChannelBackupToOlympus(
                            lndDir,
                            isTestnet,
                            pubkey,
                            seedPhrase,
                            setStatus
                        );
                    }
                },
                {
                    text: localeString('views.Tools.migration.export.local'),
                    style: 'default',
                    onPress: async () => {
                        await exportChannelDb(lndDir, isTestnet, setStatus);
                    }
                }
            ]
        );
    } else {
        Alert.alert(
            localeString('views.Tools.migration.export.title'),
            warningText,
            [
                {
                    text: localeString('general.cancel'),
                    style: 'cancel'
                },
                {
                    text: localeString('general.ok'),
                    style: 'default',
                    onPress: async () => {
                        await exportChannelDb(lndDir, isTestnet, setStatus);
                    }
                }
            ]
        );
    }
};

/**
 * Imports a channel backup zip file (works for both SQLite and bolt DB).
 * Clears existing files in the graph directory and unzips the backup,
 * which must contain the channel database of the wallet's DB backend.
 */
export const importChannelDb = async (
    sourceUri: string,
    fileName: string,
    lndDir: string,
    isTestnet: boolean,
    isSqlite: boolean
) => {
    const validation = await validateChannelBackupFile(sourceUri, fileName);
    if (!validation.valid) {
        throw new Error(validation.error);
    }

    const localPath = await resolveToLocalPath(sourceUri);
    const destFolder = getGraphDir(lndDir, isTestnet);

    if (!(await RNFS.exists(destFolder))) {
        await RNFS.mkdir(destFolder);
    }

    // A file left behind here could pass assertChannelDbRestored in place of
    // the backup's database, so a failed clear fails the import
    const existing = await RNFS.readDir(destFolder);
    for (const item of existing) {
        if (item.isFile()) {
            await RNFS.unlink(item.path);
        }
    }

    try {
        await unzipFile(localPath, destFolder);
    } finally {
        // Remove the copy resolveToLocalPath made, whether or not the unzip
        // worked, but never the file the user picked
        if (
            localPath.startsWith(`${RNFS.CachesDirectoryPath}/zeus-import-temp`)
        ) {
            await RNFS.unlink(localPath).catch(() => {});
        }
    }
    await assertChannelDbRestored(destFolder, isSqlite);
};
