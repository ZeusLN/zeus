import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

// stop() resolves at once when no node is published yet, which is the case
// while buildNode is waiting on VSS. The native modules must not let that
// build publish the stopped wallet's node once VSS answers: stop() and every
// buildNode() advance a build generation, and a build publishes only if its
// generation is still current.

const read = (file: string) =>
    fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

const between = (source: string, start: string, end: string) => {
    const from = source.indexOf(start);
    expect(from).toBeGreaterThanOrEqual(0);
    const to = source.indexOf(end, from + start.length);
    expect(to).toBeGreaterThan(from);
    return source.slice(from, to);
};

// Kotlin has no compiler or JVM test harness in this repo, so this part is a
// source scan of the publication path in LdkNodeModule.kt.
describe('Android LdkNodeModule build generation (source scan)', () => {
    const source = read(
        'android/app/src/main/java/app/zeusln/zeus/LdkNodeModule.kt'
    );
    const buildNode = between(
        source,
        'fun buildNode(',
        'private fun applyBuilderSettings('
    );
    const stop = between(
        source,
        'fun stop(promise: Promise)',
        'fun syncWallets('
    );

    it('advances the generation in stop() before the null-node early return', () => {
        const advance = stop.indexOf('this@LdkNodeModule.buildGeneration++');
        expect(advance).toBeGreaterThan(stop.indexOf('synchronized(nodeLock)'));
        expect(advance).toBeLessThan(stop.indexOf('if (node == null)'));
    });

    it('captures a new generation when buildNode() starts', () => {
        const start = buildNode.indexOf(
            'val (generation, previousDirBuild) = synchronized(nodeLock)'
        );
        expect(start).toBeGreaterThanOrEqual(0);
        expect(
            buildNode.indexOf('++this@LdkNodeModule.buildGeneration')
        ).toBeGreaterThan(start);
        expect(
            buildNode.indexOf('++this@LdkNodeModule.buildGeneration')
        ).toBeLessThan(buildNode.indexOf('moduleScope.launch'));
    });

    it('publishes the built node only under a current-generation check', () => {
        const assignments = buildNode.match(
            /this@LdkNodeModule\.node = [^\n]+/g
        );
        expect(assignments).toEqual([
            'this@LdkNodeModule.node = null',
            'this@LdkNodeModule.node = builtNode'
        ]);
        const publish = between(
            buildNode,
            'val published = synchronized(nodeLock)',
            'if (!published)'
        );
        expect(
            publish.indexOf('generation == this@LdkNodeModule.buildGeneration')
        ).toBeLessThan(publish.indexOf('this@LdkNodeModule.node = builtNode'));
        expect(buildNode).toContain(
            'rejectSupersededBuild(builtNode, promise)'
        );
    });

    // stop() and the next buildNode() take nodeLock, so a local build that
    // holds it cannot overlap them on the same storage dir
    it('runs the local fallback build under nodeLock after the generation check', () => {
        const publish = between(
            buildNode,
            'val published = synchronized(nodeLock)',
            'if (!published)'
        );
        const check = publish.indexOf(
            'generation == this@LdkNodeModule.buildGeneration'
        );
        const build = publish.indexOf(
            'builtNode = localBuilder.build(nodeEntropy)'
        );
        expect(check).toBeGreaterThanOrEqual(0);
        expect(build).toBeGreaterThan(check);
        expect(build).toBeLessThan(
            publish.indexOf('this@LdkNodeModule.node = builtNode')
        );
        expect(buildNode.match(/localBuilder\.build\(/g)).toHaveLength(1);
    });

    it('decides the local fallback on its own build, not the shared node', () => {
        expect(buildNode).toContain('if (builtNode == null)');
        expect(buildNode).not.toContain('if (this@LdkNodeModule.node == null)');
    });

    it('reads restore settings before waiting on VSS', () => {
        const afterWait = buildNode.slice(buildNode.indexOf('latch.await('));
        expect(afterWait).not.toContain('storedVssFailOnError');
        expect(afterWait).not.toContain('storedStorageDirPath');
    });
});

describe('iOS LdkNodeModule build generation (source scan)', () => {
    const source = read('ios/LdkNodeMobile/LdkNodeModule.swift');
    const buildNode = between(
        source,
        'func buildNode(',
        'private func applyBuilderSettings('
    );
    const stop = between(source, 'func stop(_ resolve', 'func syncWallets(');

    it('takes the node and advances the generation in one critical section', () => {
        const helper = between(
            source,
            'private func takeNodeAndAdvanceGeneration()',
            'private func isCurrentBuild('
        );
        expect(helper).toContain('node = nil');
        expect(helper).toContain('buildGeneration &+= 1');
        expect(helper.match(/nodeLock\.lock\(\)/g)).toHaveLength(1);
        expect(stop).toContain(
            'guard let node = self.takeNodeAndAdvanceGeneration().node'
        );
        expect(buildNode).toContain(
            'let (existing, generation) = self.takeNodeAndAdvanceGeneration()'
        );
        expect(stop).not.toContain('self.takeNode()');
        expect(buildNode).not.toContain('self.takeNode()');
    });

    it('publishes and runs the local fallback build only through publishNode', () => {
        expect(buildNode).not.toContain('self.setNode(');
        const publish = buildNode.indexOf(
            'try self.publishNode(builtNode, generation: generation)'
        );
        const build = buildNode.indexOf('localBuilder.build(');
        expect(publish).toBeGreaterThanOrEqual(0);
        expect(build).toBeGreaterThan(publish);
        expect(build).toBeLessThan(buildNode.indexOf('guard published != nil'));
        const publishNode = between(
            source,
            'private func publishNode(',
            'private func rejectSupersededBuild('
        );
        const check = publishNode.indexOf(
            'guard generation == buildGeneration else { return nil }'
        );
        expect(check).toBeGreaterThanOrEqual(0);
        expect(publishNode.indexOf('guard node == nil else')).toBeGreaterThan(
            check
        );
        expect(publishNode.indexOf('buildLocal()')).toBeGreaterThan(check);
    });

    it('reads restore settings before waiting on VSS', () => {
        const afterWait = buildNode.slice(buildNode.indexOf('semaphore.wait('));
        expect(afterWait).not.toContain('storedVssFailOnError');
        expect(afterWait).not.toContain('storedStorageDirPath');
    });
});

// A restore build (failHard) that fails removes its storage dir so a partial
// local DB cannot shadow VSS on the next attempt. If the same wallet is
// reopened meanwhile, the newer build must not start in that dir until the
// older build's cleanup has run. A build waits only for the last fail-hard
// build of its own dir, since no other build removes the dir.
describe('Android LdkNodeModule storage dir handoff (source scan)', () => {
    const source = read(
        'android/app/src/main/java/app/zeusln/zeus/LdkNodeModule.kt'
    );
    const buildNode = between(
        source,
        'fun buildNode(',
        'private fun applyBuilderSettings('
    );
    const launch = buildNode.indexOf('moduleScope.launch');

    it('queues behind the last fail-hard build of its dir where it takes the generation', () => {
        const locked = between(
            buildNode,
            'val (generation, previousDirBuild) = synchronized(nodeLock)',
            'moduleScope.launch'
        );
        expect(locked).toContain(
            'val previous = this@LdkNodeModule.storageDirBuilds[storageDirPath]'
        );
        // Only a fail-hard build is recorded for later builds to wait for
        expect(between(locked, 'if (buildDone != null) {', '}')).toContain(
            'this@LdkNodeModule.storageDirBuilds[storageDirPath] = StorageDirBuild(buildDone, vssTimeoutSeconds)'
        );
        expect(locked.split('storageDirBuilds[')).toHaveLength(3);
        expect(locked).toContain('++this@LdkNodeModule.buildGeneration');
        expect(buildNode).toContain(
            'val buildDone = if (failHard) CompletableDeferred<Unit>() else null'
        );
    });

    it('reads the fail-hard flag once, when buildNode() is called', () => {
        const read = buildNode.indexOf(
            'val failHard = this.storedVssFailOnError'
        );
        expect(read).toBeGreaterThanOrEqual(0);
        expect(read).toBeLessThan(launch);
        expect(buildNode.split('storedVssFailOnError')).toHaveLength(2);
    });

    it('reads its VSS timeout once, when buildNode() is called, and records it with the build', () => {
        const read = buildNode.indexOf(
            'val vssTimeoutSeconds = this.storedVssBuildTimeoutSeconds'
        );
        expect(read).toBeGreaterThanOrEqual(0);
        expect(read).toBeLessThan(launch);
        expect(buildNode.split('storedVssBuildTimeoutSeconds')).toHaveLength(2);
        // The timeout that bounds this build's VSS call is the one later
        // builds of the dir size their wait from
        expect(buildNode).toContain(
            'latch.await(vssTimeoutSeconds, java.util.concurrent.TimeUnit.SECONDS)'
        );
        expect(buildNode).toContain(
            'val previousBuildVssTimeoutSeconds = previousDirBuild?.vssTimeoutSeconds ?: 0L'
        );
        expect(source).toContain(
            'private class StorageDirBuild(val done: CompletableDeferred<Unit>, val vssTimeoutSeconds: Long)'
        );
    });

    it('builds in the dir it queued on', () => {
        expect(buildNode.split('storedStorageDirPath')).toHaveLength(2);
        expect(
            buildNode.indexOf('val storageDirPath = this.storedStorageDirPath')
        ).toBeLessThan(launch);
        expect(buildNode).toContain('storageDirPath = storageDirPath,');
    });

    it('waits for the previous build of its dir for the VSS timeout plus 10 s before building', () => {
        const wait = buildNode.indexOf(
            'withTimeoutOrNull(waitSeconds * 1000) { previousBuild.await() }'
        );
        expect(wait).toBeGreaterThan(launch);
        expect(wait).toBeLessThan(buildNode.indexOf('Builder.fromConfig('));
        // A fail-hard build can spend the whole VSS timeout in its build
        // call, so a fixed 10 s wait gave up on one that was still running.
        expect(
            between(
                buildNode,
                'if (previousBuild != null && !previousBuild.isCompleted)',
                'previousBuild.await()'
            )
        ).toContain('val waitSeconds = previousBuildVssTimeoutSeconds + 10');
        expect(buildNode).not.toContain(
            'withTimeoutOrNull(10_000) { previousBuild.await() }'
        );
        expect(
            between(
                buildNode,
                'withTimeoutOrNull(waitSeconds * 1000) { previousBuild.await() }',
                'return@launch'
            )
        ).toContain('promise.reject("build_in_progress"');
    });

    it('does not build after being superseded during the waits', () => {
        const check = buildNode.indexOf('if (!isCurrentBuild(generation))');
        expect(check).toBeGreaterThan(
            buildNode.indexOf('previousBuild.await()')
        );
        expect(check).toBeGreaterThan(buildNode.indexOf('prev.join(10_000)'));
        expect(check).toBeLessThan(buildNode.indexOf('val config = Config('));
        expect(
            between(buildNode, 'if (!isCurrentBuild(generation))', '}')
        ).toContain('rejectSupersededBuild(null, promise)');
    });

    it('releases the dir after the failure cleanup, from the build thread once it is orphaned', () => {
        const failHard = between(
            buildNode,
            'if (vssError != null && failHard)',
            'return@launch'
        );
        expect(failHard).toContain('deleteRecursively()');
        const finallyBlock = buildNode.slice(
            buildNode.lastIndexOf('finally {')
        );
        expect(finallyBlock).toContain(
            'if (buildDone != null && !dualThreadReleasesDir)'
        );
        expect(finallyBlock).toContain(
            'releaseStorageDir(buildDone, previousBuild)'
        );

        const orphan = between(
            buildNode,
            'if (!resultClaimed.compareAndSet(false, true))',
            'dualThread.start()'
        );
        expect(orphan.indexOf('deleteRecursively()')).toBeGreaterThan(0);
        expect(
            orphan.indexOf(
                'buildDone?.let { releaseStorageDir(it, previousBuild) }'
            )
        ).toBeGreaterThan(orphan.indexOf('deleteRecursively()'));
        expect(between(buildNode, 'if (!completed) {', 'vssError =')).toContain(
            'dualThreadReleasesDir = true'
        );
        expect(buildNode.split('releaseStorageDir(')).toHaveLength(3);
    });

    // An Error from the FFI (not an Exception) used to end the thread
    // before latch.countDown(), so the orphan cleanup and the release of
    // the dir never ran
    it('counts down and runs the orphan cleanup when the FFI throws any Throwable', () => {
        const thread = between(
            buildNode,
            'val dualThread = Thread {',
            'latch.countDown()'
        );
        expect(thread).toContain('} catch (e: Throwable) {');
        expect(thread).not.toContain('catch (e: Exception)');
        expect(thread).toContain(
            'dualBuildError = e as? Exception ?: Exception(e)'
        );
    });

    it('keeps the dir held after giving up until the previous build is done', () => {
        const release = between(
            source,
            'private fun releaseStorageDir(',
            'private suspend fun rejectSupersededBuild('
        );
        expect(release).toContain(
            'previousBuild.invokeOnCompletion { buildDone.complete(Unit) }'
        );
    });
});

describe('iOS LdkNodeModule storage dir handoff (source scan)', () => {
    const source = read('ios/LdkNodeMobile/LdkNodeModule.swift');
    const buildNode = between(
        source,
        'func buildNode(',
        'private func applyBuilderSettings('
    );
    const dispatch = buildNode.indexOf(
        'DispatchQueue.global(qos: .userInitiated).async { [weak self] in'
    );

    it('queues behind the last fail-hard build of its dir before the build starts', () => {
        const helper = between(
            source,
            'private func queueStorageDirBuild(',
            '/// Publishes a built node'
        );
        // Only a fail-hard build is recorded for later builds to wait for
        expect(
            between(helper, 'if let buildDone = buildDone {', '}')
        ).toContain(
            'storageDirBuilds[storageDirPath] = StorageDirBuild(done: buildDone, vssTimeout: vssTimeout)'
        );
        expect(buildNode).toContain(
            'let buildDone: DispatchGroup? = failHard ? DispatchGroup() : nil'
        );
        const read = buildNode.indexOf(
            'let failHard = self.storedVssFailOnError'
        );
        expect(read).toBeGreaterThanOrEqual(0);
        expect(read).toBeLessThan(dispatch);
        expect(buildNode.split('storedVssFailOnError')).toHaveLength(2);
        const queue = buildNode.indexOf(
            'self.queueStorageDirBuild(storageDirPath, buildDone: buildDone, vssTimeout: vssTimeout)'
        );
        expect(queue).toBeGreaterThan(
            buildNode.indexOf('self.takeNodeAndAdvanceGeneration()')
        );
        expect(queue).toBeLessThan(dispatch);
        // A build that gives up waiting holds the dir until the previous
        // build is done
        expect(buildNode.indexOf('previousBuild.notify(')).toBeLessThan(
            dispatch
        );
    });

    it('builds in the dir it queued on', () => {
        expect(buildNode.split('storedStorageDirPath')).toHaveLength(2);
        expect(
            buildNode.indexOf('let storageDirPath = self.storedStorageDirPath')
        ).toBeLessThan(dispatch);
        expect(buildNode).toContain('storageDirPath: storageDirPath,');
    });

    it('waits for the previous build of its dir for the VSS timeout plus 10 s, then checks it is still current', () => {
        const wait = buildNode.indexOf(
            'previousBuild.wait(timeout: .now() + waitSeconds)'
        );
        expect(wait).toBeGreaterThan(dispatch);
        expect(
            between(
                buildNode,
                'if let previousBuild = previousBuild',
                'previousBuild.wait(timeout: .now() + waitSeconds)'
            )
        ).toContain('let waitSeconds = previousBuildVssTimeout + 10');
        // The previous build's own timeout, read when it was called. A
        // restore uses 180 s, so the new build's timeout would be too short.
        const read = buildNode.indexOf(
            'let vssTimeout = self.storedVssBuildTimeout'
        );
        expect(read).toBeGreaterThanOrEqual(0);
        expect(read).toBeLessThan(dispatch);
        expect(buildNode.split('storedVssBuildTimeout')).toHaveLength(2);
        expect(buildNode).toContain(
            'semaphore.wait(timeout: .now() + vssTimeout)'
        );
        expect(buildNode).toContain(
            'let previousBuildVssTimeout = previousDirBuild?.vssTimeout ?? 0'
        );
        expect(buildNode).not.toContain(
            'previousBuild.wait(timeout: .now() + 10)'
        );
        expect(
            between(
                buildNode,
                'previousBuild.wait(timeout: .now() + waitSeconds)',
                'return'
            )
        ).toContain('reject("build_in_progress"');
        const check = buildNode.indexOf(
            'guard self.isCurrentBuild(generation) else'
        );
        expect(check).toBeGreaterThan(wait);
        expect(check).toBeLessThan(buildNode.indexOf('let config = Config('));
    });

    it('is done with the dir only after the closure and its FFI call have finished', () => {
        const closure = buildNode.slice(dispatch);
        expect(closure.indexOf('defer { buildDone?.leave() }')).toBeLessThan(
            closure.indexOf('guard let self = self')
        );
        const workItem = between(
            buildNode,
            'let workItem = DispatchWorkItem {',
            'async(execute: workItem)'
        );
        expect(workItem.indexOf('buildDone?.leave()')).toBeGreaterThan(
            workItem.indexOf('removeItem(atPath: storageDirPath)')
        );
        expect(workItem).toContain('buildDone?.enter()');
    });
});

// Compiles the iOS build/stop code out of LdkNodeModule.swift against fake
// LDK Node types and runs the build/stop races. Needs swiftc and the
// macOS SDK, so it is skipped on the Linux CI runners.
const hasSwiftc = (() => {
    if (process.platform !== 'darwin') return false;
    try {
        execFileSync('xcrun', ['--find', 'swiftc'], { stdio: 'pipe' });
        return true;
    } catch {
        return false;
    }
})();

const extractSwift = () => {
    const source = read('ios/LdkNodeMobile/LdkNodeModule.swift');
    return [
        between(
            source,
            'class LdkNodeModule: RCTEventEmitter {',
            '    @objc\n    override static func moduleName()'
        ),
        between(
            source,
            '    /// Thread-safe read of the current Node reference.',
            '    private func resetStoredConfig()'
        ),
        between(
            source,
            '    @objc(buildNode:passphrase:resolver:rejecter:)',
            '    @objc(syncWallets:rejecter:)'
        )
    ].join('\n');
};

const SWIFT_HARNESS = (module: string) => `import Foundation

typealias RCTPromiseResolveBlock = @convention(block) (Any?) -> Void
typealias RCTPromiseRejectBlock = @convention(block) (String?, String?, Error?) -> Void
class RCTEventEmitter: NSObject {}
class LogFileObserver { func stopObserving() {} }
typealias PublicKey = String
typealias SocketAddress = String
enum Network { case bitcoin }
enum LogLevel { case info }
struct AnchorChannelsConfig {
    var trustedPeersNoReserve: [PublicKey]
    var perChannelReserveSats: UInt64
}
struct Config {
    var storageDirPath: String
    var network: Network
    var listeningAddresses: [SocketAddress]?
    var announcementAddresses: [SocketAddress]?
    var nodeAlias: String?
    var trustedPeers0conf: [PublicKey]
    var probingLiquidityLimitMultiplier: UInt64
    var anchorChannelsConfig: AnchorChannelsConfig?
    var routeParameters: String?
}
struct BackgroundSyncConfig {
    var onchainWalletSyncIntervalSecs: UInt64
    var lightningWalletSyncIntervalSecs: UInt64
    var feeRateCacheUpdateIntervalSecs: UInt64
}
struct EsploraSyncConfig { var backgroundSyncConfig: BackgroundSyncConfig? }
struct NodeEntropy {
    static func fromBip39Mnemonic(mnemonic: String, passphrase: String?) -> NodeEntropy { NodeEntropy() }
}
struct NotRunning: Error {}

let vssEntered = DispatchSemaphore(value: 0)
let vssRelease = DispatchSemaphore(value: 0)
var blockLocalBuild = false
let localEntered = DispatchSemaphore(value: 0)
let localRelease = DispatchSemaphore(value: 0)
let builtNodes = NSMutableArray()

// Shadows Foundation's NSLock for the module code, so a scenario can run
// code right after its own thread releases nodeLock
let hookLock = Foundation.NSLock()
var afterUnlock: (() -> Void)?
var hookThread: Thread?
final class NSLock {
    private let inner = Foundation.NSLock()
    func lock() { inner.lock() }
    func unlock() {
        inner.unlock()
        hookLock.lock()
        var hook: (() -> Void)? = nil
        if Thread.current == hookThread {
            hook = afterUnlock
            afterUnlock = nil
        }
        hookLock.unlock()
        hook?()
    }
}

final class Node: NSObject {
    var started = false
    var stopCalls = 0
    func start() throws { started = true }
    func stop() throws {
        stopCalls += 1
        if !started { throw NotRunning() }
        started = false
    }
}

// Restore scenarios: the next failingDualBuilds dual-store builds write a
// partial local DB and then fail (after failRelease if blockFailingBuild).
// With writeWalletFiles, a successful build writes ldk_node_data.sqlite
// into its storage dir when it enters VSS.
var failingDualBuilds = 0
var blockFailingBuild = false
let failEntered = DispatchSemaphore(value: 0)
let failRelease = DispatchSemaphore(value: 0)
var writeWalletFiles = false
struct VssRefused: Error {}

// "ffi:<dir>" when a successful dual-store build enters VSS, and
// "cleanup:<dir>" when the module removes a storage dir
let events = NSMutableArray()
func record(_ event: String, _ path: String) {
    hookLock.lock()
    events.add(event + ":" + URL(fileURLWithPath: path).lastPathComponent)
    hookLock.unlock()
}
func writeFile(_ dir: String, _ name: String) {
    try! Foundation.FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
    try! Data(name.utf8).write(to: URL(fileURLWithPath: dir + "/" + name))
}
func fileExists(_ path: String) -> Bool {
    Foundation.FileManager.default.fileExists(atPath: path)
}

// Shadows Foundation's FileManager for the module code, so a scenario can
// run code right before a failed build removes its storage dir
var beforeRemove: (() -> Void)?
final class FileManager {
    static let \`default\` = FileManager()
    func removeItem(atPath path: String) throws {
        hookLock.lock()
        let hook = beforeRemove
        beforeRemove = nil
        hookLock.unlock()
        hook?()
        record("cleanup", path)
        try Foundation.FileManager.default.removeItem(atPath: path)
    }
}

final class Builder {
    let config: Config?
    init(_ config: Config? = nil) { self.config = config }
    static func fromConfig(config: Config) -> Builder { Builder(config) }
    func setChainSourceEsplora(serverUrl: String, config: EsploraSyncConfig?) {}
    func setGossipSourceRgs(rgsServerUrl: String) {}
    func setPathfindingScoresSource(url: String) {}
    func setLiquiditySourceLsps1(nodeId: PublicKey, address: SocketAddress, token: String?) {}
    func setLiquiditySourceLsps2(nodeId: PublicKey, address: SocketAddress, token: String?) {}
    func setLiquiditySourceLsps7(nodeId: PublicKey, address: SocketAddress, token: String?) {}
    func setFilesystemLogger(logFilePath: String, maxLogLevel: LogLevel) {}
    func buildWithDualStoreAndFixedHeaders(nodeEntropy: NodeEntropy, vssUrl: String, storeId: String, fixedHeaders: [String: String]) throws -> Node {
        let dir = config!.storageDirPath
        hookLock.lock()
        let fail = failingDualBuilds > 0
        if fail { failingDualBuilds -= 1 }
        hookLock.unlock()
        if fail {
            writeFile(dir, "partial.sqlite")
            if blockFailingBuild {
                failEntered.signal()
                failRelease.wait()
            }
            throw VssRefused()
        }
        if writeWalletFiles {
            record("ffi", dir)
            writeFile(dir, "ldk_node_data.sqlite")
        }
        vssEntered.signal()
        vssRelease.wait()
        let node = Node()
        builtNodes.add(node)
        return node
    }
    func build(nodeEntropy: NodeEntropy) throws -> Node {
        if blockLocalBuild {
            localEntered.signal()
            localRelease.wait()
        }
        let node = Node()
        builtNodes.add(node)
        return node
    }
}

${module}

    func errorMessage(_ error: Error) -> String { "\\(error)" }
}

extension LdkNodeModule {
    func configureForTest(vss: Bool, path: String = NSTemporaryDirectory(), failHard: Bool = false, vssTimeout: TimeInterval = 30) {
        builder = Builder()
        storedStorageDirPath = path
        storedVssUrl = vss ? "https://vss.invalid" : nil
        storedVssStoreId = vss ? "store" : nil
        storedVssBuildTimeout = vssTimeout
        storedVssFailOnError = failHard
    }
    var currentNode: Node? { getNode() }
}

final class BuildCall {
    let settled = DispatchSemaphore(value: 0)
    var outcome = "pending"
    init(_ module: LdkNodeModule) {
        module.buildNode("mnemonic", passphrase: nil, resolver: { _ in
            self.outcome = "resolved"
            self.settled.signal()
        }, rejecter: { code, _, _ in
            self.outcome = "rejected:\\(code ?? "")"
            self.settled.signal()
        })
    }
}

func waitOrFail(_ semaphore: DispatchSemaphore, _ what: String) {
    if semaphore.wait(timeout: .now() + 5) == .timedOut {
        print("{\\"error\\":\\"timed out waiting for \\(what)\\"}")
        exit(1)
    }
}

func node(_ index: Int) -> Node? {
    index < builtNodes.count ? builtNodes[index] as? Node : nil
}

func stopAndWait(_ module: LdkNodeModule) {
    let stopped = DispatchSemaphore(value: 0)
    module.stop({ _ in stopped.signal() }, rejecter: { _, _, _ in stopped.signal() })
    waitOrFail(stopped, "stop")
}

// A build of dir "wallet" fails: a restore (fail-hard) build for restore-*
// modes, a normal build for reopen-*. While it fails, the wallet is stopped
// and a new build of the next dir starts. Reports whether the new build
// reached VSS within 1 s (before the old build's cleanup could run), the
// order of the new build's VSS call and the old cleanup, and which files
// are left.
func reopenScenario(_ mode: String) -> [String: Any] {
    let module = LdkNodeModule()
    let root = NSTemporaryDirectory() + "ldk-restore-" + UUID().uuidString
    let wallet = root + "/wallet"
    let next = mode == "restore-other-wallet" ? root + "/other" : wallet
    // The new build is a restore too, except in restore-reopen and
    // restore-reopen-slow-during-vss
    let slow = mode == "restore-reopen-slow-during-vss"
    let newFailHard = mode != "restore-reopen" && !slow && mode.hasPrefix("restore-")
    defer { try? Foundation.FileManager.default.removeItem(atPath: root) }
    module.configureForTest(vss: true, path: wallet, failHard: mode.hasPrefix("restore-"))
    failingDualBuilds = 1
    writeWalletFiles = true

    var newBuild: BuildCall?
    var newReachedVssFirst = false
    let reopen = {
        stopAndWait(module)
        // A normal reopen has a shorter VSS timeout than a restore
        module.configureForTest(vss: true, path: next, failHard: newFailHard, vssTimeout: slow ? 1 : 30)
        newBuild = BuildCall(module)
        newReachedVssFirst = vssEntered.wait(timeout: .now() + 1) == .success
    }

    let old: BuildCall
    if mode.hasSuffix("-during-vss") {
        // Reopened while the old build is still in its VSS call
        blockFailingBuild = true
        old = BuildCall(module)
        waitOrFail(failEntered, "old build to reach VSS")
        reopen()
        // Keep the restore in its VSS call for longer than 10 s and longer
        // than the reopen's own timeout plus 10 s
        if slow { Thread.sleep(forTimeInterval: 12) }
        failRelease.signal()
    } else {
        // Reopened after the old build's VSS call failed, right before it
        // removes the dir
        beforeRemove = reopen
        old = BuildCall(module)
    }
    waitOrFail(old.settled, "old build")
    // A new build that gave up waiting never reaches VSS
    if !newReachedVssFirst && newBuild!.outcome == "pending" {
        waitOrFail(vssEntered, "new build to reach VSS")
    }
    vssRelease.signal()
    waitOrFail(newBuild!.settled, "new build")
    return [
        "old": old.outcome,
        "new": newBuild!.outcome,
        "newReachedVssFirst": newReachedVssFirst,
        "events": events,
        "newFilesKept": fileExists(next + "/ldk_node_data.sqlite"),
        "partialRemoved": !fileExists(wallet + "/partial.sqlite")
    ]
}

// argv[1]:
//   (none)      dual-store build, nothing interferes
//   stop        stop() while the dual-store build waits on VSS
//   overlap     an older build finishes while a newer buildNode() is
//               taking the old node, right after it releases nodeLock
//   local-stop  stop() while a local-only build is running
//   restore-*,  see reopenScenario
//   reopen-*
func scenario(_ mode: String) -> [String: Any] {
    if mode.hasPrefix("restore-") || mode.hasPrefix("reopen-") {
        return reopenScenario(mode)
    }
    let module = LdkNodeModule()
    if mode == "local-stop" {
        module.configureForTest(vss: false)
        blockLocalBuild = true
        let a = BuildCall(module)
        waitOrFail(localEntered, "local build")
        let stopped = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            module.stop({ _ in stopped.signal() }, rejecter: { _, _, _ in stopped.signal() })
        }
        let stopReturnedEarly = stopped.wait(timeout: .now() + 0.3) == .success
        localRelease.signal()
        waitOrFail(a.settled, "build")
        if !stopReturnedEarly { waitOrFail(stopped, "stop") }
        return [
            "stopReturnedDuringBuild": stopReturnedEarly,
            "outcome": a.outcome,
            "published": module.currentNode != nil,
            "builtNodeStopped": (node(0)?.stopCalls ?? 0) > 0
        ]
    }

    module.configureForTest(vss: true)
    let a = BuildCall(module)
    waitOrFail(vssEntered, "first build to reach VSS")
    if mode == "overlap" {
        hookLock.lock()
        hookThread = Thread.current
        afterUnlock = {
            vssRelease.signal()
            waitOrFail(a.settled, "first build")
        }
        hookLock.unlock()
        let b = BuildCall(module)
        waitOrFail(vssEntered, "second build to reach VSS")
        vssRelease.signal()
        waitOrFail(b.settled, "second build")
        return [
            "first": a.outcome,
            "firstNodeStopped": (node(0)?.stopCalls ?? 0) > 0,
            "second": b.outcome,
            "publishedIsSecond": module.currentNode != nil && module.currentNode === node(1)
        ]
    }
    if mode == "stop" {
        let stopped = DispatchSemaphore(value: 0)
        module.stop({ _ in stopped.signal() }, rejecter: { _, _, _ in stopped.signal() })
        waitOrFail(stopped, "stop")
    }
    vssRelease.signal()
    waitOrFail(a.settled, "build")
    return [
        "outcome": a.outcome,
        "published": module.currentNode != nil,
        "builtNodeStopped": (node(0)?.stopCalls ?? 0) > 0
    ]
}

// stop() resolves on the main queue once it has stopped a published node,
// so the scenario runs off the main thread
let mode = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : ""
DispatchQueue.global().async {
    let report = scenario(mode)
    let json = try! JSONSerialization.data(withJSONObject: report, options: [.sortedKeys])
    print(String(data: json, encoding: .utf8)!)
    exit(0)
}
dispatchMain()
`;

(hasSwiftc ? describe : describe.skip)(
    'iOS LdkNodeModule build and stop races (compiled, macOS only)',
    () => {
        let dir: string;
        let binary: string;

        beforeAll(() => {
            dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ldk-build-gen-'));
            const source = path.join(dir, 'harness.swift');
            binary = path.join(dir, 'harness');
            fs.writeFileSync(source, SWIFT_HARNESS(extractSwift()));
            execFileSync('xcrun', ['swiftc', source, '-o', binary], {
                stdio: 'pipe'
            });
        }, 120000);

        afterAll(() => {
            if (dir) fs.rmSync(dir, { recursive: true, force: true });
        });

        const run = (...args: string[]) =>
            JSON.parse(
                execFileSync(binary, args, {
                    encoding: 'utf8',
                    // NSLog output from the module goes to stderr
                    stdio: ['ignore', 'pipe', 'pipe']
                })
            );

        it('publishes the node when nothing stops the build', () => {
            expect(run()).toEqual({
                outcome: 'resolved',
                published: true,
                builtNodeStopped: false
            });
        });

        it('discards the node of a build that stop() overtook', () => {
            expect(run('stop')).toEqual({
                outcome: 'rejected:build_cancelled',
                published: false,
                builtNodeStopped: true
            });
        });

        it('does not let an older build publish while a newer one takes the node', () => {
            expect(run('overlap')).toEqual({
                first: 'rejected:build_cancelled',
                firstNodeStopped: true,
                second: 'resolved',
                publishedIsSecond: true
            });
        });

        it('makes stop() wait for a local build instead of overlapping it', () => {
            expect(run('local-stop')).toEqual({
                stopReturnedDuringBuild: false,
                outcome: 'resolved',
                published: false,
                builtNodeStopped: true
            });
        });

        // The new build here is not a restore; it waits because the old
        // one is
        it('starts a reopened wallet only after the failed restore removed its dir', () => {
            expect(run('restore-reopen')).toEqual({
                old: 'rejected:vss_error',
                new: 'resolved',
                newReachedVssFirst: false,
                events: ['cleanup:wallet', 'ffi:wallet'],
                newFilesKept: true,
                partialRemoved: true
            });
        });

        // The old build was superseded before it failed, and still removes
        // its partial local DB
        it('makes a wallet reopened during a restore wait for that restore to fail and clean up', () => {
            expect(run('restore-reopen-during-vss')).toEqual({
                old: 'rejected:vss_error',
                new: 'resolved',
                newReachedVssFirst: false,
                events: ['cleanup:wallet', 'ffi:wallet'],
                newFilesKept: true,
                partialRemoved: true
            });
        });

        // The restore has a 30 s VSS timeout and the reopen 1 s. The reopen
        // waits for the restore's timeout, not for 10 s or its own.
        it('makes a reopen wait for a restore that stays in its VSS call longer than 10 s', () => {
            expect(run('restore-reopen-slow-during-vss')).toEqual({
                old: 'rejected:vss_error',
                new: 'resolved',
                newReachedVssFirst: false,
                events: ['cleanup:wallet', 'ffi:wallet'],
                newFilesKept: true,
                partialRemoved: true
            });
        }, 30000);

        it('does not delay a build of another wallet while a restore cleans up', () => {
            expect(run('restore-other-wallet')).toEqual({
                old: 'rejected:vss_error',
                new: 'resolved',
                newReachedVssFirst: true,
                events: ['ffi:other', 'cleanup:wallet'],
                newFilesKept: true,
                partialRemoved: true
            });
        });

        // A build that is not a restore never removes its dir, so a wallet
        // reopened during it starts at once, as before
        it('does not delay a reopened wallet behind a build that is not a restore', () => {
            expect(run('reopen-during-vss')).toEqual({
                old: 'rejected:build_cancelled',
                new: 'resolved',
                newReachedVssFirst: true,
                events: ['ffi:wallet'],
                newFilesKept: true,
                partialRemoved: false
            });
        });
    }
);
