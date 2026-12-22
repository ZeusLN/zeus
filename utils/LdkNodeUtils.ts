/**
 * Embedded LDK Node Utilities
 *
 * Utility functions for creating and managing embedded LDK Node wallets.
 */

import { Platform } from 'react-native';
import RNFS from 'react-native-fs';
import LdkNode from '../ldknode/LdkNodeInjection';
import type {
    Network,
    P2mrDescriptorPolicy,
    P2mrSpendPath,
    P2mrWalletConfig,
    PqP2pConfig
} from '../ldknode/LdkNode.d';

import { localeString } from './LocaleUtils';
import { assertValidNodeDir } from './NodeDirUtils';
import { retry } from './SleepUtils';
import { deriveVssSigningKeyFromSeed } from './VssAuthUtils';

export type SupportedNetwork =
    | 'mainnet'
    | 'testnet'
    | 'signet'
    | 'regtest'
    | 'mutinynet'
    | 'shrincsnet';

export type EsploraServer = { key: string; value: string };

// Default Esplora servers
export const ESPLORA_SERVERS_MAINNET: EsploraServer[] = [
    { key: 'ZEUS', value: 'https://electrs.zeusln.com' },
    { key: 'Alby', value: 'https://electrs.getalbypro.com' },
    { key: 'Blockstream', value: 'https://blockstream.info/api' },
    { key: 'Mempool.space', value: 'https://mempool.space/api' }
];

export const ESPLORA_SERVERS_TESTNET: EsploraServer[] = [
    { key: 'Mempool.space', value: 'https://mempool.space/testnet/api' },
    { key: 'Blockstream', value: 'https://blockstream.info/testnet/api' }
];

export const ESPLORA_SERVERS_SIGNET: EsploraServer[] = [
    { key: 'Mempool.space', value: 'https://mempool.space/signet/api' }
];

export const ESPLORA_SERVERS_MUTINYNET: EsploraServer[] = [
    { key: 'Mutinynet', value: 'https://mutinynet.com/api' }
];

export const ESPLORA_SERVERS_SHRINCSNET: EsploraServer[] = [
    { key: 'SHRINCSnet', value: 'https://mempool.shrincsnet.com/api' }
];

// SHRINCSnet uses Electrum because mempool.shrincsnet.com/api does not serve
// /fee-estimates (returns 404).
export const ELECTRUM_SERVERS_SHRINCSNET: EsploraServer[] = [
    { key: 'Hashcover (SHRINCSnet)', value: 'ssl://hashcover.space:50002' },
    {
        key: 'SHRINCSnet Electrs',
        value: 'ssl://electrs.shrincsnet.com:50002'
    }
];

export const DEFAULT_SHRINCS_TREE_DEPTH = 8;

// Default VSS (Versioned Storage Service) server
export const DEFAULT_VSS_SERVER = 'https://vss.zeusln.com/vss';

// Default RGS (Rapid Gossip Sync) servers
// The /v2 endpoints serve RGS format v2 snapshots, which include node
// announcement data (features + addresses). LDK requires that data to
// deliver BOLT 12 invoice_requests: DefaultMessageRouter only sends
// onion messages to direct peers, so it must be able to look up an
// offer's introduction node in the graph and connect to it directly.
export const RGS_SERVERS_MAINNET: EsploraServer[] = [
    {
        key: 'ZEUS (rgs.zeusln.com)',
        value: 'https://rgs.zeusln.com/snapshot/v2'
    },
    {
        key: 'LDK (rapidsync.lightningdevkit.org)',
        value: 'https://rapidsync.lightningdevkit.org/snapshot/v2'
    }
];

// Note the path asymmetry: the LDK server routes testnet v2 at
// /testnet/v2/snapshot, not /testnet/snapshot/v2 like mainnet.
export const RGS_SERVERS_TESTNET: EsploraServer[] = [
    {
        key: 'LDK (rapidsync.lightningdevkit.org)',
        value: 'https://rapidsync.lightningdevkit.org/testnet/v2/snapshot'
    }
];

// Default pathfinding scores server
export const DEFAULT_SCORER_URL = 'https://scores.zeusln.com/latest.bin';

// Native-module error string emitted while `buildNode` is still rebuilding
// the node reference on its background queue
const LDK_NODE_NOT_INITIALIZED = 'Node not initialized';

// Local sentinel for the gap between the node existing and reporting running
const LDK_NODE_NOT_RUNNING_YET = 'LDK Node not running yet';

/**
 * Get the shared base directory that holds every wallet's LDK Node data
 */
export function getLdkNodeBaseDirectory(): string {
    return `${RNFS.DocumentDirectoryPath}/ldk-node`;
}

/**
 * Get the storage directory path for LDK Node data
 */
export function getLdkNodeStoragePath(nodeDir: string): string {
    // Every create, start, and delete of a wallet directory resolves its
    // path here, so this check covers all of them
    assertValidNodeDir(nodeDir);
    return `${getLdkNodeBaseDirectory()}/${nodeDir}`;
}

/**
 * Path of the marker file recording that a restore from VSS into this
 * wallet's directory has begun and not yet completed. It lives next to the
 * wallet directory rather than inside it because the native module deletes
 * that directory when a hard-fail build fails.
 */
function getLdkNodeRestoreMarkerPath(nodeDir: string): string {
    return `${getLdkNodeStoragePath(nodeDir)}.restoring`;
}

async function removeLdkNodeRestoreMarker(nodeDir: string): Promise<void> {
    const restoreMarker = getLdkNodeRestoreMarkerPath(nodeDir);
    if (await RNFS.exists(restoreMarker)) {
        await RNFS.unlink(restoreMarker);
    }
}

// Wallets whose restore from VSS was begun by this JS context. While the
// process lives, the native module owns the cleanup of a restore that
// failed or timed out (see createLdkNodeWallet); only a marker left by a
// previous process means the partial DB is orphaned.
const restoresBegun = new Set<string>();

/**
 * Exclude the shared ldk-node base directory, and thereby every wallet's
 * subdirectory, from iOS iCloud/iTunes backups. RNFS.mkdir with
 * NSURLIsExcludedFromBackupKey creates intermediate directories and
 * (re)applies the flag even when the directory already exists, so this is
 * safe to run idempotently on every node start. Non-fatal by design: a
 * failure to set the flag must never prevent the node from starting; it
 * is retried on the next start. No-op on Android, where
 * allowBackup="false" already keeps app data out of backups.
 */
export async function ensureLdkNodeBackupExclusion(): Promise<void> {
    if (Platform.OS !== 'ios') return;
    try {
        await RNFS.mkdir(getLdkNodeBaseDirectory(), {
            NSURLIsExcludedFromBackupKey: true
        });
    } catch (e) {
        console.warn(
            'LDK Node: failed to exclude data directory from backups:',
            e
        );
    }
}

/**
 * Create the LDK Node storage directory if it doesn't exist
 */
export async function createLdkNodeDirectory(nodeDir: string): Promise<string> {
    await ensureLdkNodeBackupExclusion();

    const storagePath = getLdkNodeStoragePath(nodeDir);

    const exists = await RNFS.exists(storagePath);
    if (!exists) {
        await RNFS.mkdir(storagePath);
    }

    return storagePath;
}

/**
 * Convert network string to LDK Node network type
 */
export function getNetworkType(network: SupportedNetwork): Network {
    switch (network) {
        case 'mainnet':
            return 'bitcoin';
        case 'testnet':
            return 'testnet';
        case 'signet':
            return 'signet';
        case 'mutinynet':
            return 'signet';
        case 'shrincsnet':
            return 'signet';
        case 'regtest':
            return 'regtest';
        default:
            return 'bitcoin';
    }
}

/**
 * Get all Esplora servers for a network
 */
export function getEsploraServersForNetwork(
    network: SupportedNetwork
): EsploraServer[] {
    switch (network) {
        case 'mainnet':
            return ESPLORA_SERVERS_MAINNET;
        case 'testnet':
            return ESPLORA_SERVERS_TESTNET;
        case 'signet':
            return ESPLORA_SERVERS_SIGNET;
        case 'mutinynet':
            return ESPLORA_SERVERS_MUTINYNET;
        case 'shrincsnet':
            return ESPLORA_SERVERS_SHRINCSNET;
        case 'regtest':
            return [{ key: 'Localhost', value: 'http://localhost:3000' }];
        default:
            return ESPLORA_SERVERS_MAINNET;
    }
}

/**
 * Get default Esplora server for network
 */
export function getDefaultEsploraServer(network: SupportedNetwork): string {
    return getEsploraServersForNetwork(network)[0]?.value || '';
}

/**
 * Get all Electrum servers for a network (currently used for SHRINCSnet)
 */
export function getElectrumServersForNetwork(
    network: SupportedNetwork
): EsploraServer[] {
    switch (network) {
        case 'shrincsnet':
            return ELECTRUM_SERVERS_SHRINCSNET;
        default:
            return [];
    }
}

/**
 * Get default Electrum server for network (undefined when Esplora is used)
 */
export function getDefaultElectrumServer(
    network: SupportedNetwork
): string | undefined {
    return getElectrumServersForNetwork(network)[0]?.value || undefined;
}

/**
 * Whether the network uses a P2MR + SHRINCS post-quantum wallet
 */
export function isP2mrNetwork(network: SupportedNetwork): boolean {
    return network === 'shrincsnet';
}

export function getDefaultP2mrSpendPath(
    policy: P2mrDescriptorPolicy
): P2mrSpendPath {
    switch (policy) {
        case 'double_protection':
        case 'single_protection':
        case 'dual_leaf':
        case 'hashstone_three_leaf':
            return 'ecc';
        case 'triple_bagged':
            return 'triple_bagged';
        case 'hybrid':
        default:
            return 'hybrid';
    }
}

/**
 * Default post-quantum P2P transport and onion routing configuration.
 * Strictly gated to SHRINCSnet; all other networks remain classical-only.
 */
export function getDefaultPqP2pConfig(
    network: SupportedNetwork
): PqP2pConfig | undefined {
    if (network === 'shrincsnet') {
        return {
            transportMode: 'pq_preferred_with_fallback',
            onionMode: 'pq_preferred'
        };
    }
    return undefined;
}

/**
 * Get all RGS servers for a network
 */
export function getRgsServersForNetwork(
    network: SupportedNetwork
): EsploraServer[] {
    switch (network) {
        case 'mainnet':
            return RGS_SERVERS_MAINNET;
        case 'testnet':
            return RGS_SERVERS_TESTNET;
        default:
            return [];
    }
}

/**
 * Get default RGS server for network
 */
export function getDefaultRgsServer(
    network: SupportedNetwork
): string | undefined {
    return getRgsServersForNetwork(network)[0]?.value || undefined;
}

/**
 * Generate a new mnemonic seed phrase
 */
export async function generateMnemonic(
    wordCount: number = 12
): Promise<string> {
    return await LdkNode.mnemonic.generateMnemonic(wordCount);
}

/**
 * Shared node initialization: resolves defaults, derives VSS config, and calls initializeNode.
 */
async function initNode({
    storagePath,
    mnemonic,
    passphrase,
    network,
    esploraServerUrl,
    electrumServerUrl,
    rgsServerUrl,
    scorerUrl,
    listeningAddresses,
    lsps1Config,
    trustedPeers0conf,
    vssServerUrl,
    failOnVssError,
    registerFreshShrincsState,
    p2mrDescriptorPolicy,
    p2mrSpendMode
}: {
    storagePath: string;
    mnemonic: string;
    passphrase?: string;
    network: SupportedNetwork;
    esploraServerUrl?: string;
    electrumServerUrl?: string;
    rgsServerUrl?: string;
    scorerUrl?: string;
    listeningAddresses?: string[];
    lsps1Config?: {
        nodeId: string;
        address: string;
        token?: string | null;
        mlkemPubkey?: string | null;
    };
    trustedPeers0conf?: string[];
    vssServerUrl?: string;
    failOnVssError?: boolean;
    registerFreshShrincsState?: boolean;
    p2mrDescriptorPolicy?: P2mrDescriptorPolicy;
    p2mrSpendMode?: 'ecc' | 'p521' | 'shrincs';
}): Promise<{ vssError?: string }> {
    const networkType = getNetworkType(network);
    const resolvedElectrumUrl =
        electrumServerUrl || getDefaultElectrumServer(network);
    const esploraUrl = resolvedElectrumUrl
        ? undefined
        : esploraServerUrl || getDefaultEsploraServer(network);
    const resolvedDescriptorPolicy: P2mrDescriptorPolicy =
        p2mrDescriptorPolicy || 'double_protection';
    const p2mrWalletConfig: P2mrWalletConfig | undefined = isP2mrNetwork(
        network
    )
        ? {
              descriptorPolicy: resolvedDescriptorPolicy,
              defaultSpendPath:
                  p2mrSpendMode ||
                  getDefaultP2mrSpendPath(resolvedDescriptorPolicy),
              shrincsTreeDepth: DEFAULT_SHRINCS_TREE_DEPTH,
              registerFreshShrincsState: !!registerFreshShrincsState
          }
        : undefined;
    const pqP2pConfig = getDefaultPqP2pConfig(network);
    const rgsUrl = rgsServerUrl || getDefaultRgsServer(network);
    const vssUrl = vssServerUrl || DEFAULT_VSS_SERVER;

    // Derive VSS signing keypair using native PBKDF2 (avoids ~3s JS PBKDF2).
    // The seed is derived once and reused for both storeId and auth headers.
    const seedHex = await LdkNode.crypto.mnemonicToSeed(mnemonic, passphrase);
    const vssKey = deriveVssSigningKeyFromSeed(Buffer.from(seedHex, 'hex'));
    const vssStoreId = Buffer.from(vssKey.publicKey).toString('hex');

    return await LdkNode.utils.initializeNode({
        network: networkType,
        storagePath,
        esploraServerUrl: esploraUrl,
        electrumServerUrl: resolvedElectrumUrl,
        p2mrWalletConfig,
        pqP2pConfig,
        mnemonic,
        passphrase: passphrase || null,
        rgsServerUrl: rgsUrl,
        scorerUrl,
        listeningAddresses,
        lsps1Config,
        trustedPeers0conf,
        vssConfig: {
            url: vssUrl,
            storeId: vssStoreId
        },
        vssKey,
        failOnVssError
    });
}

/**
 * Create a new LDK Node wallet
 */
export async function createLdkNodeWallet({
    nodeDir,
    seedMnemonic,
    wordCount = 12,
    passphrase,
    network,
    esploraServerUrl,
    rgsServerUrl,
    scorerUrl,
    listeningAddresses,
    lsps1Config,
    trustedPeers0conf,
    vssServerUrl,
    failOnVssError,
    p2mrDescriptorPolicy
}: {
    nodeDir: string;
    seedMnemonic?: string;
    wordCount?: number;
    passphrase?: string;
    network: SupportedNetwork;
    esploraServerUrl?: string;
    rgsServerUrl?: string;
    scorerUrl?: string;
    listeningAddresses?: string[];
    lsps1Config?: {
        nodeId: string;
        address: string;
        token?: string | null;
        mlkemPubkey?: string | null;
    };
    trustedPeers0conf?: string[];
    vssServerUrl?: string;
    failOnVssError?: boolean;
    p2mrDescriptorPolicy?: P2mrDescriptorPolicy;
}): Promise<{
    mnemonic: string;
    storagePath: string;
    vssError?: string;
}> {
    // Create storage directory
    const storagePath = await createLdkNodeDirectory(nodeDir);

    // Generate mnemonic if not provided (new wallet). Only a freshly
    // generated mnemonic may register SHRINCS counter 0; restores must stay
    // unregistered so they automatically fall back to stateless signatures.
    const isFreshWallet = !seedMnemonic;
    let mnemonic = seedMnemonic;
    if (!mnemonic) {
        mnemonic = await generateMnemonic(wordCount);
    }

    let vssError: string | undefined;
    try {
        const result = await initNode({
            storagePath,
            mnemonic,
            passphrase,
            network,
            esploraServerUrl,
            rgsServerUrl,
            scorerUrl,
            listeningAddresses,
            lsps1Config,
            trustedPeers0conf,
            vssServerUrl,
            failOnVssError,
            registerFreshShrincsState: isFreshWallet,
            p2mrDescriptorPolicy
        });
        vssError = result.vssError;
    } catch (e: any) {
        // A failed build can leave a partially-written local DB behind.
        // If it survived, later dual-store builds would read the partial
        // local state instead of VSS — remove the directory so a retry
        // starts clean. On vss_error/build_in_progress the native side
        // owns the cleanup: a timed-out build may still be running in
        // there, and unlinking under it could leave partial state behind.
        const nativeOwnsCleanup =
            e?.code === 'vss_error' || e?.code === 'build_in_progress';
        if (!nativeOwnsCleanup) {
            try {
                await deleteLdkNodeWallet(nodeDir);
            } catch (cleanupError) {
                console.warn(
                    'LDK Node: failed to clean up wallet dir after failed init:',
                    cleanupError
                );
            }
        }
        throw e;
    }

    return {
        mnemonic,
        storagePath,
        vssError
    };
}

/**
 * Start an existing LDK Node wallet
 */
export async function startLdkNodeWallet({
    nodeDir,
    seedMnemonic,
    passphrase,
    network,
    esploraServerUrl,
    rgsServerUrl,
    scorerUrl,
    listeningAddresses,
    lsps1Config,
    trustedPeers0conf,
    vssServerUrl,
    p2mrDescriptorPolicy,
    p2mrSpendMode,
    skipInit,
    onSyncStart
}: {
    nodeDir: string;
    seedMnemonic: string;
    passphrase?: string;
    network: SupportedNetwork;
    esploraServerUrl?: string;
    rgsServerUrl?: string;
    scorerUrl?: string;
    listeningAddresses?: string[];
    lsps1Config?: {
        nodeId: string;
        address: string;
        token?: string | null;
        mlkemPubkey?: string | null;
    };
    trustedPeers0conf?: string[];
    vssServerUrl?: string;
    p2mrDescriptorPolicy?: P2mrDescriptorPolicy;
    p2mrSpendMode?: 'ecc' | 'p521' | 'shrincs';
    skipInit?: boolean;
    onSyncStart?: () => void;
}): Promise<{ vssError?: string; esploraError?: string; rgsError?: string }> {
    // Idempotent repair for wallets created before the backup exclusion
    // existed; never throws, so it cannot block node start
    await ensureLdkNodeBackupExclusion();

    let vssError: string | undefined;

    if (!skipInit) {
        const storagePath = getLdkNodeStoragePath(nodeDir);
        // If the wallet's local DB is missing (e.g. config arrived on a new
        // device via cloud keychain sync), this start is effectively a
        // restore-from-seed: building a fresh local node on VSS failure
        // would look like an empty wallet and shadow the VSS backup.
        let hasLocalDb = await RNFS.exists(
            `${storagePath}/ldk_node_data.sqlite`
        );
        // A restore fills the local DB key by key. If the process died
        // mid-restore (app closed while waiting on VSS) the file exists
        // but holds only part of the wallet, and ldk-node would read it
        // instead of VSS and come up with no channels. The marker written
        // below outlives the process, so start the restore over.
        const restoreMarker = getLdkNodeRestoreMarkerPath(nodeDir);
        if (hasLocalDb && (await RNFS.exists(restoreMarker))) {
            if (!restoresBegun.has(nodeDir)) {
                await RNFS.unlink(storagePath);
            }
            hasLocalDb = false;
        }
        if (!hasLocalDb) {
            restoresBegun.add(nodeDir);
            await RNFS.mkdir(getLdkNodeBaseDirectory());
            await RNFS.writeFile(restoreMarker, '', 'utf8');
        }
        const result = await initNode({
            storagePath,
            mnemonic: seedMnemonic,
            passphrase,
            network,
            esploraServerUrl,
            rgsServerUrl,
            scorerUrl,
            listeningAddresses,
            lsps1Config,
            trustedPeers0conf,
            vssServerUrl,
            failOnVssError: !hasLocalDb,
            p2mrDescriptorPolicy,
            p2mrSpendMode
        });
        vssError = result.vssError;
        // A hard-fail build only resolves once the local DB holds the
        // whole VSS backup, so the wallet can be trusted from here on. If
        // the marker cannot be removed this throws before the node starts,
        // so a DB with a marker never holds state newer than VSS and the
        // next start can safely discard it
        if (!hasLocalDb) {
            await removeLdkNodeRestoreMarker(nodeDir);
        }
    }

    // Start the node — start() kicks off background tasks (including fee estimation)
    // that can reject asynchronously, so we catch those too
    let esploraError: string | undefined;
    let rgsError: string | undefined;
    let nodeStarted = false;

    try {
        await retry({
            fn: () => LdkNode.node.start(),
            maxRetries: 5,
            delayMs: 500,
            shouldRetry: (e: any) => {
                const errMsg = e?.message || e?.toString?.() || String(e);
                return errMsg.includes(LDK_NODE_NOT_INITIALIZED);
            }
        });
        nodeStarted = true;
        console.log('LDK Node: Started successfully');
    } catch (e: any) {
        const errorMsg = e?.message || e?.toString?.() || String(e);
        console.warn('LDK Node: Start error:', errorMsg);
        if (
            errorMsg.includes('FeerateEstimation') ||
            errorMsg.includes('fee rate')
        ) {
            esploraError = errorMsg;
            // Node may still be running despite fee estimation failure —
            // attempt sync to detect RGS errors too
            nodeStarted = true;
        } else {
            // Surface non-fee-rate failures to the caller instead of
            // returning silently — a phantom-success makes the downstream
            // waitForLdkNodeReady timeout in 60s with a misleading error.
            throw e;
        }
    }

    // Only sync if the node actually started
    if (nodeStarted) {
        if (
            network === 'shrincsnet' &&
            lsps1Config?.nodeId &&
            lsps1Config?.address &&
            lsps1Config?.mlkemPubkey
        ) {
            try {
                await LdkNode.peers.connectPq({
                    nodeId: lsps1Config.nodeId,
                    mlkemPubkeyHex: lsps1Config.mlkemPubkey,
                    address: lsps1Config.address
                });
                console.log(
                    'LDK Node: Connected to SHRINCSnet LSP over PQNoise'
                );
            } catch (e: any) {
                console.warn(
                    'LDK Node: SHRINCSnet PQNoise LSP connect failed (falling back):',
                    e?.message || e
                );
            }
        }

        onSyncStart?.();
        try {
            await LdkNode.node.syncWallets();
            console.log('LDK Node: Sync complete');
        } catch (e: any) {
            const errorMsg = e?.message || e?.toString?.() || String(e);
            console.warn('LDK Node: Sync error:', errorMsg);

            if (
                errorMsg.includes('FeerateEstimation') ||
                errorMsg.includes('Esplora') ||
                errorMsg.includes('fee rate')
            ) {
                esploraError = errorMsg;
            } else if (
                errorMsg.includes('RapidGossipSync') ||
                errorMsg.includes('Rgs') ||
                errorMsg.includes('gossip')
            ) {
                rgsError = errorMsg;
            } else if (!errorMsg.includes('NotRunning')) {
                esploraError = errorMsg;
            }
        }

        // Check if RGS actually populated — use the node status timestamp
        // rather than graph counts, which can race with background RGS sync
        try {
            const status = await LdkNode.node.status();
            if (!status.latestRgsSnapshotTimestamp && !rgsError) {
                rgsError = localeString('components.AlertModal.rgsEmptyGraph');
            }
        } catch (e) {
            console.log('LDK Node: Could not fetch node status:', e);
        }
    }

    return { vssError, esploraError, rgsError };
}

/**
 * Wait for the LDK Node native module to report a running node.
 *
 * `buildNode` clears the native node reference up-front and rebuilds it on
 * a background queue, so any call into the module during that window
 * rejects with "Node not initialized". Retries `status()` calls (treating
 * both that error and a transient `!isRunning` as retryable) so callers
 * can tolerate that race instead of surfacing it as a fatal startup error.
 */
export async function waitForLdkNodeReady(
    timeoutMs: number = 60000
): Promise<void> {
    await retry({
        fn: async () => {
            const status = await LdkNode.node.status();
            if (!status.isRunning) throw new Error(LDK_NODE_NOT_RUNNING_YET);
        },
        maxRetries: Math.floor(timeoutMs / 500),
        delayMs: 500,
        shouldRetry: (e: any) => {
            const errMsg = e?.message || e?.toString?.() || String(e);
            return (
                errMsg.includes(LDK_NODE_NOT_INITIALIZED) ||
                errMsg.includes(LDK_NODE_NOT_RUNNING_YET)
            );
        }
    });
}

/**
 * Stop a running LDK Node
 */
export async function stopLdkNode(): Promise<void> {
    try {
        await LdkNode.node.stop();
    } catch (e) {
        console.log('Error stopping LDK Node:', e);
    }
}

/**
 * Delete LDK Node wallet data
 */
export async function deleteLdkNodeWallet(nodeDir: string): Promise<void> {
    const storagePath = getLdkNodeStoragePath(nodeDir);
    const exists = await RNFS.exists(storagePath);
    if (exists) {
        await RNFS.unlink(storagePath);
    }
    await removeLdkNodeRestoreMarker(nodeDir);
}

export default {
    getLdkNodeBaseDirectory,
    getLdkNodeStoragePath,
    ensureLdkNodeBackupExclusion,
    createLdkNodeDirectory,
    getNetworkType,
    getEsploraServersForNetwork,
    getDefaultEsploraServer,
    getElectrumServersForNetwork,
    getDefaultElectrumServer,
    isP2mrNetwork,
    getRgsServersForNetwork,
    getDefaultRgsServer,
    generateMnemonic,
    createLdkNodeWallet,
    startLdkNodeWallet,
    waitForLdkNodeReady,
    stopLdkNode,
    deleteLdkNodeWallet,
    ESPLORA_SERVERS_MAINNET,
    ESPLORA_SERVERS_TESTNET,
    ESPLORA_SERVERS_SIGNET,
    ESPLORA_SERVERS_MUTINYNET,
    ESPLORA_SERVERS_SHRINCSNET,
    ELECTRUM_SERVERS_SHRINCSNET,
    DEFAULT_SHRINCS_TREE_DEPTH,
    RGS_SERVERS_MAINNET,
    RGS_SERVERS_TESTNET,
    DEFAULT_VSS_SERVER
};
