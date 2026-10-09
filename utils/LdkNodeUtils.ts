/**
 * Embedded LDK Node Utilities
 *
 * Utility functions for creating and managing embedded LDK Node wallets.
 */

import { Platform } from 'react-native';
import RNFS from 'react-native-fs';
import LdkNode from '../ldknode/LdkNodeInjection';
import type { NodeBuildControl } from '../ldknode/LdkNodeInjection';
import type { Network } from '../ldknode/LdkNode.d';

import { localeString } from './LocaleUtils';
import { assertValidNodeDir } from './NodeDirUtils';
import { NodeLifecycleController } from './NodeLifecycleController';
import { retry } from './SleepUtils';
import { deriveVssSigningKeyFromSeed } from './VssAuthUtils';

export const ldkNodeLifecycle = new NodeLifecycleController('ldk-node');

// The code the native modules reject a superseded build with
export const LDK_NODE_BUILD_CANCELLED = 'build_cancelled';

const buildCancelledError = (): Error =>
    Object.assign(new Error('The node was stopped before its build finished'), {
        code: LDK_NODE_BUILD_CANCELLED
    });

const isNativeOwnedCleanup = (e: any): boolean =>
    e?.code === 'vss_error' || e?.code === 'build_in_progress';

// Native builds that may still be running, by wallet dir. This includes
// builds a superseded start or create stopped waiting for: those keep
// writing the wallet's storage dir until VSS answers or the build times out.
// Each promise resolves to the build's rejection reason (or undefined on
// fulfillment) so deferred cleanup can tell when native still owns cleanup.
const nodeBuilds = new Map<string, Promise<unknown>>();

// Deferred directory cleanups scheduled after a cancelled createLdkNodeWallet,
// tracked per wallet dir so deleteLdkNodeWallet (e.g. Clear Data's orphan
// sweep) waits for them instead of issuing concurrent RNFS.unlink calls.
const nodeCleanups = new Map<string, Promise<void>>();

const trackNodeBuild = (
    nodeDir: string,
    build: Promise<unknown>
): Promise<unknown> => {
    const settled = build.then(
        () => undefined,
        (err) => err
    );
    nodeBuilds.set(nodeDir, settled);
    // A later build of the same dir only starts once this one has settled
    // (see waitForNodeBuild), so the entry is still this build's
    settled.then(() => {
        if (nodeBuilds.get(nodeDir) === settled) {
            nodeBuilds.delete(nodeDir);
        }
    });
    return settled;
};

/**
 * Waits for a build of `nodeDir` left running by a superseded transition.
 * With `cancelled`, stops waiting once the caller is superseded too.
 */
const waitForNodeBuild = async (
    nodeDir: string,
    cancelled?: Promise<never>
): Promise<unknown> => {
    const pending = nodeBuilds.get(nodeDir);
    if (!pending) return undefined;
    console.log('LDK Node: waiting for an earlier build of this wallet');
    return cancelled ? Promise.race([pending, cancelled]) : pending;
};

const waitForNodeCleanup = async (nodeDir: string): Promise<void> => {
    const pending = nodeCleanups.get(nodeDir);
    if (!pending) return;
    await pending;
};

/**
 * Ties a build to the lifecycle generation of the transition running it:
 * once a newer transition is requested, the build is abandoned with a
 * `build_cancelled` error instead of holding the queue until VSS answers.
 */
const buildControlFor = (
    nodeDir: string,
    generation: number
): {
    buildControl: NodeBuildControl;
    waitForStartedBuild: () => Promise<unknown>;
} => {
    let startedBuild: Promise<unknown> | undefined;
    const cancelled: Promise<never> = ldkNodeLifecycle
        .whenSuperseded(generation)
        .then(() => {
            throw buildCancelledError();
        });
    // Rejects for every superseded transition, raced or not
    cancelled.catch(() => undefined);
    return {
        buildControl: {
            throwIfCancelled: () => {
                if (!ldkNodeLifecycle.isCurrentGeneration(generation)) {
                    throw buildCancelledError();
                }
            },
            cancelled,
            onBuildStarted: (build) => {
                startedBuild = trackNodeBuild(nodeDir, build);
            }
        },
        waitForStartedBuild: () => startedBuild ?? Promise.resolve(undefined)
    };
};

export type SupportedNetwork =
    | 'mainnet'
    | 'testnet'
    | 'signet'
    | 'regtest'
    | 'mutinynet';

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
    rgsServerUrl,
    scorerUrl,
    listeningAddresses,
    lsps1Config,
    trustedPeers0conf,
    vssServerUrl,
    failOnVssError,
    skipVss,
    buildControl
}: {
    storagePath: string;
    mnemonic: string;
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
    };
    trustedPeers0conf?: string[];
    vssServerUrl?: string;
    failOnVssError?: boolean;
    // Build on the local store only; see startLdkNodeWallet
    skipVss?: boolean;
    buildControl: NodeBuildControl;
}): Promise<{ vssError?: string }> {
    const networkType = getNetworkType(network);
    const esploraUrl = esploraServerUrl || getDefaultEsploraServer(network);
    const rgsUrl = rgsServerUrl || getDefaultRgsServer(network);

    let vssConfig: { url: string; storeId: string } | undefined;
    let vssKey: { privateKey: Uint8Array; publicKey: Uint8Array } | undefined;
    if (!skipVss) {
        // Derive VSS signing keypair using native PBKDF2 (avoids ~3s JS PBKDF2).
        // The seed is derived once and reused for both storeId and auth headers.
        const seedHex = await LdkNode.crypto.mnemonicToSeed(
            mnemonic,
            passphrase
        );
        vssKey = deriveVssSigningKeyFromSeed(Buffer.from(seedHex, 'hex'));
        vssConfig = {
            url: vssServerUrl || DEFAULT_VSS_SERVER,
            storeId: Buffer.from(vssKey.publicKey).toString('hex')
        };
    }

    try {
        const result = await LdkNode.utils.initializeNode({
            network: networkType,
            storagePath,
            esploraServerUrl: esploraUrl,
            mnemonic,
            passphrase: passphrase || null,
            rgsServerUrl: rgsUrl,
            scorerUrl,
            listeningAddresses,
            lsps1Config,
            trustedPeers0conf,
            vssConfig,
            vssKey,
            failOnVssError,
            buildControl
        });
        buildControl.throwIfCancelled();
        return result;
    } catch (e: any) {
        if (e?.code === LDK_NODE_BUILD_CANCELLED) {
            // An abandoned build may still be waiting on VSS or may have just
            // published its node before cancellation was observed. Stop the
            // native node and advance the native build generation before the
            // next transition configures its wallet. Idempotent
            try {
                await LdkNode.node.stop();
            } catch (stopError) {
                console.log(
                    'LDK Node: stop after a cancelled build:',
                    stopError
                );
            }
        }
        throw e;
    }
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
    failOnVssError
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
    };
    trustedPeers0conf?: string[];
    vssServerUrl?: string;
    failOnVssError?: boolean;
}): Promise<{
    mnemonic: string;
    storagePath: string;
    vssError?: string;
}> {
    return ldkNodeLifecycle.create(nodeDir, async (gen) => {
        const { buildControl, waitForStartedBuild } = buildControlFor(
            nodeDir,
            gen
        );
        // A newer transition was requested before this one ran
        buildControl.throwIfCancelled();

        // Create storage directory
        const storagePath = await createLdkNodeDirectory(nodeDir);

        // Generate mnemonic if not provided (new wallet)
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
                buildControl
            });
            vssError = result.vssError;
        } catch (e: any) {
            // A failed build can leave a partially-written local DB behind.
            // If it survived, later dual-store builds would read the partial
            // local state instead of VSS — remove the directory so a retry
            // starts clean. On vss_error/build_in_progress the native side
            // owns the cleanup: a timed-out build may still be running in
            // there, and unlinking under it could leave partial state behind.
            const nativeOwnsCleanup = isNativeOwnedCleanup(e);
            if (e?.code === LDK_NODE_BUILD_CANCELLED) {
                // An abandoned build may still be writing the directory: wait
                // for it before removing the dir, skip JS unlink if native
                // rejected with vss_error/build_in_progress (native owns
                // cleanup), and track the cleanup so deleteLdkNodeWallet (e.g.
                // Clear Data's orphan sweep) waits for it.
                const cleanup = waitForStartedBuild()
                    .then((buildError) => {
                        if (!isNativeOwnedCleanup(buildError)) {
                            return deleteLdkNodeWalletFiles(nodeDir);
                        }
                    })
                    .catch((cleanupError) =>
                        console.warn(
                            'LDK Node: failed to clean up wallet dir after cancelled init:',
                            cleanupError
                        )
                    )
                    .finally(() => {
                        if (nodeCleanups.get(nodeDir) === cleanup) {
                            nodeCleanups.delete(nodeDir);
                        }
                    });
                nodeCleanups.set(nodeDir, cleanup);
            } else if (!nativeOwnsCleanup) {
                try {
                    await deleteLdkNodeWalletFiles(nodeDir);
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
    });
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
    skipInit,
    offline,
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
    };
    trustedPeers0conf?: string[];
    vssServerUrl?: string;
    skipInit?: boolean;
    // ConnectivityStore.isOffline at call time
    offline?: boolean;
    onSyncStart?: () => void;
}): Promise<{
    vssError?: string;
    esploraError?: string;
    rgsError?: string;
    superseded?: boolean;
}> {
    const {
        result: { vssError, esploraError: startEsploraError, nodeStarted },
        generation
    } = await ldkNodeLifecycle.start(nodeDir, async (gen) => {
        const { buildControl } = buildControlFor(nodeDir, gen);
        // A newer transition was requested before this one ran
        buildControl.throwIfCancelled();

        // Idempotent repair for wallets created before the backup exclusion
        // existed; never throws, so it cannot block node start
        await ensureLdkNodeBackupExclusion();

        let initVssError: string | undefined;

        if (!skipInit) {
            // A superseded start of this wallet may have left its build
            // running in the storage dir; let it finish before the marker
            // checks below read or remove the dir
            await waitForNodeBuild(nodeDir, buildControl.cancelled);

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
                // Offline, the VSS build would wait out its 30s timeout and then
                // fall back to the local store anyway. Only an existing node can
                // skip it: without a local DB this start is a restore and must
                // fail rather than build an empty wallet. VSS is used again on
                // the next start while online.
                skipVss: offline && hasLocalDb,
                buildControl
            });
            initVssError = result.vssError;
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
        let initEsploraError: string | undefined;
        let started = false;

        try {
            await retry({
                fn: async () => {
                    // Do not start a node a newer transition will stop or
                    // replace
                    buildControl.throwIfCancelled();
                    return LdkNode.node.start();
                },
                maxRetries: 5,
                delayMs: 500,
                shouldRetry: (e: any) => {
                    const errMsg = e?.message || e?.toString?.() || String(e);
                    return errMsg.includes(LDK_NODE_NOT_INITIALIZED);
                }
            });
            started = true;
            console.log('LDK Node: Started successfully');
        } catch (e: any) {
            const errorMsg = e?.message || e?.toString?.() || String(e);
            console.warn('LDK Node: Start error:', errorMsg);
            if (
                errorMsg.includes('FeerateEstimation') ||
                errorMsg.includes('fee rate')
            ) {
                initEsploraError = errorMsg;
                // Node may still be running despite fee estimation failure —
                // attempt sync to detect RGS errors too
                started = true;
            } else {
                // Surface non-fee-rate failures to the caller instead of
                // returning silently — a phantom-success makes the downstream
                // waitForLdkNodeReady timeout in 60s with a misleading error.
                throw e;
            }
        }

        return {
            vssError: initVssError,
            esploraError: initEsploraError,
            nodeStarted: started
        };
    });

    let esploraError: string | undefined = startEsploraError;
    let rgsError: string | undefined;

    // Run network sync outside the lifecycle queue so a slow Esplora/RGS
    // response cannot block a subsequent stop/switch/delete. Gate each step
    // on the generation token so a superseded start exits without touching
    // a newer wallet's native instance.
    if (nodeStarted && ldkNodeLifecycle.isCurrentGeneration(generation)) {
        onSyncStart?.();
        try {
            await LdkNode.node.syncWallets();
            console.log('LDK Node: Sync complete');
        } catch (e: any) {
            if (ldkNodeLifecycle.isCurrentGeneration(generation)) {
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
        }

        // Check if RGS actually populated — use the node status timestamp
        // rather than graph counts, which can race with background RGS sync
        if (ldkNodeLifecycle.isCurrentGeneration(generation)) {
            try {
                const status = await LdkNode.node.status();
                if (!status.latestRgsSnapshotTimestamp && !rgsError) {
                    rgsError = localeString(
                        'components.AlertModal.rgsEmptyGraph'
                    );
                }
            } catch (e) {
                console.log('LDK Node: Could not fetch node status:', e);
            }
        }
    }

    if (!ldkNodeLifecycle.isCurrentGeneration(generation)) {
        return { superseded: true };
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
 * Stop a running LDK Node.
 *
 * Queued behind the transition in progress. A start or create waiting on a
 * VSS build stops waiting as soon as this is called, so this does not wait
 * out the build timeout.
 */
export async function stopLdkNode(): Promise<void> {
    try {
        await ldkNodeLifecycle.stop(async () => {
            await LdkNode.node.stop();
        });
    } catch (e) {
        console.log('Error stopping LDK Node:', e);
    }
}

async function deleteLdkNodeWalletFiles(nodeDir: string): Promise<void> {
    const storagePath = getLdkNodeStoragePath(nodeDir);
    const exists = await RNFS.exists(storagePath);
    if (exists) {
        await RNFS.unlink(storagePath);
    }
    await removeLdkNodeRestoreMarker(nodeDir);
}

/**
 * Delete LDK Node wallet data. Does not stop the node: stop it first when
 * deleting the running wallet.
 */
export async function deleteLdkNodeWallet(nodeDir: string): Promise<void> {
    await ldkNodeLifecycle.delete(nodeDir, async () => {
        // A superseded start or create may have left a buildNode call or
        // deferred cleanup in flight for this directory. Wait for both to
        // settle before unlinking so this does not delete under an active JS
        // build call or race a pending cleanup. If a native dual-store build
        // times out while its FFI worker is still blocked on VSS, buildNode
        // settles early; coordinating past that requires native worker
        // completion tracking (follow-up).
        await waitForNodeBuild(nodeDir);
        await waitForNodeCleanup(nodeDir);
        await deleteLdkNodeWalletFiles(nodeDir);
    });
}

export default {
    ldkNodeLifecycle,
    getLdkNodeBaseDirectory,
    getLdkNodeStoragePath,
    ensureLdkNodeBackupExclusion,
    createLdkNodeDirectory,
    getNetworkType,
    getEsploraServersForNetwork,
    getDefaultEsploraServer,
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
    RGS_SERVERS_MAINNET,
    RGS_SERVERS_TESTNET,
    DEFAULT_VSS_SERVER
};
