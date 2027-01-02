import { Platform } from 'react-native';
import RNFS from 'react-native-fs';
import { saveDocuments } from '@react-native-documents/picker';
import * as CryptoJS from 'crypto-js';
import moment from 'moment';

import SettingsStore, { Node, Settings } from '../stores/SettingsStore';
import {
    NODE_CONFIG_EXPORT_SUFFIX,
    nodeConfigStagingPaths,
    safeUnlinkStagingPath
} from './NodeConfigStagingUtils';
import { isLocalPhoto } from './PhotoUtils';
import { encryptFile, decryptFile } from './ZipUtils';
import { isSameWallet } from './WalletIdentityUtils';

// Bump when the on-disk export format changes. v1 = legacy CryptoJS
// passphrase-mode blob (import-only, permanent). v2 = native AES-256-GCM
// (PBKDF2-HMAC-SHA256) blob, base64-wrapped in the JSON envelope below.
export const EXPORT_FORMAT_VERSION = 2;

// The export password is the only thing standing between a captured backup and
// the node credentials inside it, so hold it to a floor rather than accepting
// anything non-empty.
export const MIN_EXPORT_PASSWORD_LENGTH = 8;

// Measures the password by its non-whitespace-padded length so a run of spaces
// cannot pass for a passphrase. The password itself is never trimmed - export
// and import must agree on the exact bytes fed to the KDF, or a backup written
// with a leading space would no longer open.
export const isValidExportPassword = (password: string): boolean =>
    !!password && password.trim().length >= MIN_EXPORT_PASSWORD_LENGTH;

// Largest node-config file the import reads. The import holds the whole
// file in memory several times (the native read, the base64 copy sent over
// the bridge, the decoded string, the parsed JSON). An export holds remote
// wallet configs only, with wallet pictures saved as references, so it is
// about 1 KB per wallet, or 4 KB with a 1 KB macaroon, an onion host and
// an NWC URL: 1 MiB is several hundred wallets.
export const MAX_IMPORT_FILE_BYTES = 1024 * 1024;

// On-device wallets are never exported (the export picker disables them):
// their config points at a local data directory and holds the seed. A file
// that contains one anyway was not produced by ZEUS, and importing it would
// let the file choose the directory that wallet deletion later removes.
const NON_IMPORTABLE_IMPLEMENTATIONS = ['embedded-lnd', 'ldk-node'];

// Drops entries that are not node objects or that belong to an on-device
// implementation, and strips the on-device node dirs from the remote configs
// that remain: those dirs name another wallet's local data and keychain
// namespaces. Applied to every node list read from an import file.
export const getImportableNodes = (nodes: unknown[]): Node[] =>
    nodes
        .filter(
            (node: any): node is Node =>
                !!node &&
                typeof node === 'object' &&
                !Array.isArray(node) &&
                !NON_IMPORTABLE_IMPLEMENTATIONS.includes(node.implementation)
        )
        .map(
            ({ lndDir: _lndDir, ldkNodeDir: _ldkNodeDir, ...node }: any) => node
        );

const normalizeSeed = (seed: unknown): string | undefined => {
    const words = Array.isArray(seed)
        ? seed
        : typeof seed === 'string'
        ? seed.split(/\s+/)
        : [];
    const normalized = words
        .map((word) =>
            String(word ?? '')
                .toLowerCase()
                .trim()
        )
        .filter(Boolean)
        .join(' ');
    return normalized || undefined;
};

// Whether a wallet config is already on this device. The legacy restore
// offers whole settings snapshots, which also list the wallets still
// present.
//
// An on-device wallet (embedded-lnd or ldk-node) is present when an existing
// config of the same implementation uses its data directory or its seed: a
// second config on one data directory lets deleting either wipe the other,
// and a second config on the same seed is a second node with the same keys,
// which SeedRecovery refuses for the same reason. The lndDir default mirrors
// SettingsStore.updateNodeProperties. An ldk-node config without ldkNodeDir
// is matched by its mnemonic only.
//
// A remote wallet is present when an existing config is the same wallet by
// the rule the keychain purge uses (isSameWallet), so a restore does not
// add it a second time.
export const isWalletPresent = (node: any, nodes: any[] = []): boolean => {
    const implementation = node?.implementation;
    if (implementation !== 'embedded-lnd' && implementation !== 'ldk-node') {
        return nodes.some((existing) => isSameWallet(node, existing));
    }
    const dataDir = (n: any): string | undefined =>
        implementation === 'embedded-lnd' ? n?.lndDir || 'lnd' : n?.ldkNodeDir;
    const seed = (n: any): string | undefined =>
        normalizeSeed(
            implementation === 'embedded-lnd' ? n?.seedPhrase : n?.ldkMnemonic
        );
    const dir = dataDir(node);
    const nodeSeed = seed(node);
    return nodes.some(
        (existing) =>
            existing?.implementation === implementation &&
            ((!!dir && dataDir(existing) === dir) ||
                (!!nodeSeed && seed(existing) === nodeSeed))
    );
};

// True for files written before the v2 format: a v1 CryptoJS blob (MD5
// key derivation, one iteration) or an unencrypted envelope. They still
// import, but the user should export again and delete the old file.
export const isLegacyNodeConfigExport = (importData?: {
    version?: number;
    encrypted?: boolean;
}): boolean =>
    !!importData && (!importData.encrypted || (importData.version ?? 0) < 2);

interface NodeConfigExport {
    version: number;
    encrypted: boolean;
    data:
        | {
              nodes: Node[];
          }
        | string;
}

// Shared with the staging sweep so both remove files the same way: quietly,
// and without letting a failed unlink abort the caller.
const safeUnlink = safeUnlinkStagingPath;

// The wallet list draws the picture of every wallet, selected or not, so a URL
// in a backup file would be requested each time the list is shown, outside of
// Tor and without the wallet ever being used. Keep only local pictures.
const withLocalPhotoOnly = (node: Node): Node =>
    !node.photo || isLocalPhoto(node.photo)
        ? node
        : { ...node, photo: undefined };

export const saveNodeConfigs = async (
    nodes: Node[],
    settingsStore: SettingsStore
): Promise<void> => {
    const nodesToSave = nodes.map(withLocalPhotoOnly);
    // Appended inside the queued update so a write still in the queue
    // cannot be undone by a nodes array copied before it landed
    await settingsStore.updateSettings((current: Settings) => ({
        nodes: [...(current?.nodes || []), ...nodesToSave]
    }));
};

// Encrypts the selected node configs with the user's password using the native
// AES-256-GCM primitive (ZipUtils, PBKDF2-HMAC-SHA256), then prompts the user
// for a destination via the system save dialog (SAF on Android, the Files
// exporter on iOS), staged from app-private cache. Nothing is written to
// shared storage unprompted, and the export is never produced in plaintext.
// Resolves once the encrypted file has been written to the chosen
// destination; rejects with OPERATION_CANCELED if the user dismisses the
// dialog.
export const exportNodeConfigs = async (
    nodes: Node[],
    password: string
): Promise<void> => {
    // The UI enforces a confirmed password, but guard here too so this API can
    // never produce an unencrypted or trivially-keyed export.
    if (!isValidExportPassword(password)) {
        throw new Error(
            `A password of at least ${MIN_EXPORT_PASSWORD_LENGTH} characters is required to export node configs`
        );
    }

    const timestamp = moment().format('YYYYMMDD-HHmmss');
    const filename = `${timestamp}${NODE_CONFIG_EXPORT_SUFFIX}`;

    const cacheDir = RNFS.CachesDirectoryPath;
    const {
        exportPlain: plainPath,
        exportEnc: encPath,
        legacyExportDir
    } = nodeConfigStagingPaths();
    const stagingPath = `${cacheDir}/${filename}`;

    try {
        await safeUnlink(plainPath);
        await safeUnlink(encPath);

        // Sweep the share-sheet staging dir used by earlier builds of this
        // flow, in case a ciphertext envelope is still lingering in cache.
        await safeUnlink(legacyExportDir);

        // 1. Stage the plaintext payload (the native crypto API is file-based).
        const payload = JSON.stringify({ nodes });
        await RNFS.writeFile(plainPath, payload, 'utf8');

        // 2. Native PBKDF2-HMAC-SHA256 + AES-256-GCM. Output wire format is
        //    [version=0x01][salt(16)][iv(12)][ciphertext+GCM tag].
        await encryptFile(plainPath, encPath, password);

        // Plaintext is no longer needed - remove it as early as possible.
        await safeUnlink(plainPath);

        // 3. Wrap the GCM blob (base64) in a UTF-8 JSON envelope so the import
        //    side stays JSON.parse-based and the file is valid text.
        const encryptedBase64 = await RNFS.readFile(encPath, 'base64');
        await safeUnlink(encPath);

        const envelope: NodeConfigExport = {
            version: EXPORT_FORMAT_VERSION,
            encrypted: true,
            data: encryptedBase64
        };
        await RNFS.writeFile(stagingPath, JSON.stringify(envelope), 'utf8');

        // 4. Present the system save dialog. saveDocuments copies the staged
        //    envelope into the user-chosen destination before resolving, so
        //    unlike a share sheet there are no lazy readers and the staging
        //    file can be removed in finally.
        const [result] = await saveDocuments({
            sourceUris: [`file://${stagingPath}`],
            fileName: filename,
            mimeType: 'application/json',
            copy: true
        });
        if (result?.error) {
            throw new Error(result.error);
        }
    } finally {
        await safeUnlink(plainPath);
        await safeUnlink(encPath);
        await safeUnlink(stagingPath);
    }
};

// Best-effort removal of wallet config exports that older builds wrote to
// shared storage (Android public Downloads, iOS Files-visible Documents).
// They carry connection credentials, are optionally encrypted, and nothing
// ever deleted them. Only clearAllData calls this; at startup the user is
// asked about the iOS files instead (LegacyExportUtils), and Android
// Downloads is left alone because, since the save-dialog export, users
// pick Downloads on purpose for their (always encrypted) backups.
// Best-effort only: under Android scoped storage the file can only be
// removed by the install that created it, and a failed unlink can never
// succeed on a later retry.
export const purgeLegacyNodeConfigExports = async (): Promise<void> => {
    const dir =
        Platform.OS === 'ios'
            ? RNFS.DocumentDirectoryPath
            : RNFS.DownloadDirectoryPath;
    try {
        const entries = await RNFS.readDir(dir);
        for (const entry of entries) {
            if (
                entry.isFile() &&
                entry.name.endsWith(NODE_CONFIG_EXPORT_SUFFIX)
            ) {
                try {
                    await RNFS.unlink(entry.path);
                    console.log(
                        'Legacy wallet config export deleted:',
                        entry.path
                    );
                } catch (e) {
                    console.warn(
                        'Error deleting legacy wallet config export:',
                        e
                    );
                }
            }
        }
    } catch (e) {
        console.warn('Error purging legacy wallet config exports:', e);
    }
};

// Decrypts a v2 (native AES-256-GCM) export blob. Throws on a wrong password
// (the native layer rejects on GCM tag mismatch).
export const decryptExportDataV2 = async (
    encryptedBase64: string,
    password: string
): Promise<Node[]> => {
    const { importEnc: encPath, importPlain: plainPath } =
        nodeConfigStagingPaths();

    try {
        await safeUnlink(encPath);
        await safeUnlink(plainPath);

        await RNFS.writeFile(encPath, encryptedBase64, 'base64');
        await decryptFile(encPath, plainPath, password);
        await safeUnlink(encPath);

        const decryptedString = await RNFS.readFile(plainPath, 'utf8');
        const decryptedData: NodeConfigExport['data'] =
            JSON.parse(decryptedString);

        if (
            typeof decryptedData === 'string' ||
            !decryptedData ||
            !Array.isArray(decryptedData.nodes)
        ) {
            throw new Error('Invalid data structure');
        }

        return decryptedData.nodes;
    } finally {
        await safeUnlink(encPath);
        await safeUnlink(plainPath);
    }
};

// Legacy v1 decrypt: CryptoJS passphrase mode (EVP_BytesToKey, MD5, 1
// iteration). Kept permanently so previously-exported backups remain
// importable. No longer used for new exports.
export const decryptExportData = (
    encryptedData: string,
    password: string
): Node[] => {
    try {
        const decryptedString = CryptoJS.AES.decrypt(
            encryptedData,
            password
        ).toString(CryptoJS.enc.Utf8);

        if (!decryptedString) {
            throw new Error('Decryption failed - wrong password?');
        }

        const decryptedData: NodeConfigExport['data'] =
            JSON.parse(decryptedString);

        if (
            typeof decryptedData === 'string' ||
            !decryptedData ||
            !Array.isArray(decryptedData.nodes)
        ) {
            throw new Error('Invalid data structure');
        }

        return decryptedData.nodes;
    } catch (error) {
        console.error('Decryption error:', error);
        throw error;
    }
};
