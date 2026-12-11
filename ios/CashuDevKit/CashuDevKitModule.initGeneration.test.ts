import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

// initializeWallet builds a wallet's database and repository in a Task and
// then publishes them as the open wallet. When the user switches wallets
// while one is still opening, two calls build at once and the older one
// can finish last (project-loupe/audit-zeus#30). Every initializeWallet
// call and every teardown of the handles advances a generation, and a call
// publishes only if its generation is still the current one.
//
// The first block scans the Swift source, so it also runs on the Linux CI
// runners. The compiled block builds initializeWallet and the teardown
// methods out of CashuDevKitModule.swift against fake CDK types and runs
// the races. It needs swiftc and the macOS SDK, so it is skipped on Linux.

const source = fs.readFileSync(
    path.join(__dirname, 'CashuDevKitModule.swift'),
    'utf8'
);

const between = (text: string, start: string, end: string) => {
    const from = text.indexOf(start);
    expect(from).toBeGreaterThanOrEqual(0);
    const to = text.indexOf(end, from + start.length);
    expect(to).toBeGreaterThan(from);
    return text.slice(from, to);
};

// A method's body, up to the closing brace at member indentation
const method = (name: string) => between(source, `func ${name}(`, '\n    }\n');

describe('iOS CashuDevKitModule initializeWallet generation: sources', () => {
    it('takes the generation before the Task starts', () => {
        const init = method('initializeWallet');
        const take = init.indexOf(
            'let generation: UInt64 = walletQueue.sync {'
        );
        const advance = init.indexOf('self.initGeneration += 1');
        expect(take).toBeGreaterThan(-1);
        expect(advance).toBeGreaterThan(take);
        expect(advance).toBeLessThan(init.indexOf('Task {'));
    });

    it('publishes only while the generation is current and rejects otherwise', () => {
        const init = method('initializeWallet');
        const publish = between(
            init,
            'let published: Bool = walletQueue.sync {',
            'return true'
        );
        const check = publish.indexOf(
            'guard self.initGeneration == generation else { return false }'
        );
        expect(check).toBeGreaterThan(-1);
        for (const assignment of [
            'self.db = sqliteDb',
            'self.repo = newRepo',
            'self.currentDbPath = dbPath',
            'self.isInitialized = true'
        ]) {
            expect(publish.indexOf(assignment)).toBeGreaterThan(check);
        }
        expect(init).toMatch(
            /guard published else \{\s*reject\("INIT_SUPERSEDED", "[^"\n]+", nil\)\s*return\s*\}\s*resolve\(nil\)/
        );
    });

    it('opens a wallet in initializeWallet only', () => {
        expect(source.match(/isInitialized = true/g)).toHaveLength(1);
        expect(source.match(/repo = newRepo/g)).toHaveLength(1);
    });

    it.each([
        ['deleteWalletDatabase', 'walletQueue.sync {'],
        // Only when the named database is the open one: a call for another
        // wallet's file leaves the open wallet and a pending open alone
        ['closeWalletDatabase', 'lastPathComponent == dbFileName'],
        ['invalidate', 'walletQueue.sync {']
    ])(
        '%s advances the generation before it clears the handles',
        (name, after) => {
            const body = method(name);
            const queue = body.indexOf('walletQueue.sync {');
            const advance = body.search(/initGeneration \+= 1/);
            expect(queue).toBeGreaterThan(-1);
            expect(advance).toBeGreaterThan(queue);
            expect(advance).toBeGreaterThan(body.indexOf(after));
            expect(advance).toBeLessThan(body.search(/repo = nil/));
        }
    );

    it('advances the generation in every queue block that clears the handles', () => {
        const clears = [...source.matchAll(/repo = nil/g)].map(
            (match) => match.index!
        );
        expect(clears.length).toBeGreaterThan(0);
        for (const clear of clears) {
            const block = source.slice(
                source.lastIndexOf('walletQueue.sync', clear),
                clear
            );
            expect(block).toMatch(/initGeneration \+= 1/);
        }
    });
});

const hasSwiftc = (() => {
    if (process.platform !== 'darwin') return false;
    try {
        execFileSync('xcrun', ['--find', 'swiftc'], { stdio: 'pipe' });
        return true;
    } catch {
        return false;
    }
})();

// The module's stored properties, initializeWallet, and everything from
// deleteWalletDatabase to the end of the class (closeWalletDatabase,
// invalidate and the class's closing brace)
const extractModule = () => {
    expect(source).toContain('\n    private var currentDbPath: String?\n');
    const deletion = '    // MARK: - Database Deletion';
    expect(source.indexOf(deletion)).toBe(source.lastIndexOf(deletion));
    return [
        between(
            source,
            'class CashuDevKitModule: RCTEventEmitter {',
            '    // MARK: - Module Setup'
        ),
        '    private var currentDbPath: String?',
        between(
            source,
            '    @objc(initializeWallet:unit:resolver:rejecter:)',
            '    @objc(addMint:'
        ),
        source.slice(source.indexOf(deletion))
    ].join('\n');
};

const SWIFT_HARNESS = (module: string) => `import Foundation

typealias RCTPromiseResolveBlock = @convention(block) (Any?) -> Void
typealias RCTPromiseRejectBlock = @convention(block) (String?, String?, Error?) -> Void
class RCTEventEmitter: NSObject {
    func invalidate() {}
}

enum CurrencyUnit { case sat }
enum WalletDbBackend { case sqlite(path: String) }
enum FfiError: Error { case Internal(errorMessage: String) }

// Paths of the fake databases ARC has released
let releasedLock = NSLock()
var releasedPaths: [String] = []
func wasReleased(_ path: String) -> Bool {
    releasedLock.lock()
    defer { releasedLock.unlock() }
    return releasedPaths.contains(path)
}

final class WalletDatabase {
    let path: String
    init(path: String) { self.path = path }
    deinit {
        releasedLock.lock()
        releasedPaths.append(path)
        releasedLock.unlock()
    }
}
enum WalletStore { case custom(db: WalletDatabase) }
final class WalletRepository {
    let db: WalletDatabase
    init(mnemonic: String, store: WalletStore) throws {
        switch store {
        case .custom(let db): self.db = db
        }
    }
}
final class Wallet {}
final class PreparedSend {}

// Never created on disk: deleteWalletDatabase finds nothing to unlink
let walletDir = NSTemporaryDirectory() + "cashu-init-generation-\\(getpid())/"
func dbPath(_ wallet: String) -> String { walletDir + wallet + ".db" }

// Opening heldPath's database waits until the scenario releases it
var heldPath = ""
let holdEntered = DispatchSemaphore(value: 0)
let holdRelease = DispatchSemaphore(value: 0)

func createWalletDb(backend: WalletDbBackend) throws -> WalletDatabase {
    switch backend {
    case .sqlite(let path):
        if path == heldPath {
            holdEntered.signal()
            holdRelease.wait()
        }
        return WalletDatabase(path: path)
    }
}

${module}

extension CashuDevKitModule {
    func getDatabasePath(for mnemonic: String) -> String { dbPath(mnemonic) }
    func secureDatabaseFile(atPath path: String) {}
    func parseCurrencyUnit(_ unit: String) -> CurrencyUnit { .sat }
    func mapFfiError(_ error: FfiError) -> (code: String, message: String) {
        ("FFI_ERROR", "\\(error)")
    }

    func state() -> [String: Any] {
        let name = { (path: String) -> Any in
            ((path as NSString).lastPathComponent as NSString).deletingPathExtension
        }
        return walletQueue.sync {
            [
                "open": currentDbPath.map(name) ?? NSNull(),
                "repo": repo.map { name($0.db.path) } ?? NSNull(),
                "db": db.map { name($0.path) } ?? NSNull(),
                "initialized": isInitialized
            ]
        }
    }
}

func waitOrFail(_ semaphore: DispatchSemaphore, _ what: String) {
    if semaphore.wait(timeout: .now() + 10) == .timedOut {
        print("{\\"error\\":\\"timed out waiting for \\(what)\\"}")
        exit(1)
    }
}

// A superseded call's handles go when its Task returns, shortly after it
// rejects
func released(_ wallet: String) -> Bool {
    for _ in 0..<200 {
        if wasReleased(dbPath(wallet)) { return true }
        usleep(10_000)
    }
    return false
}

final class InitCall {
    let settled = DispatchSemaphore(value: 0)
    var outcome = "pending"
    init(_ module: CashuDevKitModule, _ wallet: String) {
        module.initializeWallet(wallet, unit: "sat", resolve: { _ in
            self.outcome = "resolved"
            self.settled.signal()
        }, reject: { code, _, _ in
            self.outcome = "rejected:\\(code ?? "")"
            self.settled.signal()
        })
    }
}

// Starts opening A and waits until it is inside createWalletDb
func startHeld(_ module: CashuDevKitModule) -> InitCall {
    heldPath = dbPath("A")
    let a = InitCall(module, "A")
    waitOrFail(holdEntered, "A to open its database")
    return a
}

func finishHeld(_ a: InitCall) {
    holdRelease.signal()
    waitOrFail(a.settled, "A")
}

func closeDatabase(_ module: CashuDevKitModule, _ file: String) -> Any {
    var result: Any = "pending"
    let done = DispatchSemaphore(value: 0)
    module.closeWalletDatabase(file, resolve: { value in
        result = value ?? NSNull()
        done.signal()
    }, reject: { code, _, _ in
        result = "rejected:\\(code ?? "")"
        done.signal()
    })
    waitOrFail(done, "closeWalletDatabase")
    return result
}

// argv[1]:
//   single       A opens, nothing else happens
//   sequential   A opens, then B opens
//   overtaken    B is called and opens while A is still opening
//   delete       deleteWalletDatabase while A is opening
//   close        B is open, A is opening, closeWalletDatabase(B)
//   close-other  B is open, A is opening, closeWalletDatabase(C)
//   invalidate   invalidate() while A is opening
func scenario(_ mode: String) -> [String: Any] {
    let module = CashuDevKitModule()
    var report: [String: Any] = [:]
    switch mode {
    case "single":
        let a = InitCall(module, "A")
        waitOrFail(a.settled, "A")
        report = ["a": a.outcome]
    case "sequential":
        let a = InitCall(module, "A")
        waitOrFail(a.settled, "A")
        let b = InitCall(module, "B")
        waitOrFail(b.settled, "B")
        report = ["a": a.outcome, "b": b.outcome, "aReleased": released("A")]
    case "overtaken":
        let a = startHeld(module)
        let b = InitCall(module, "B")
        waitOrFail(b.settled, "B")
        finishHeld(a)
        report = [
            "a": a.outcome,
            "b": b.outcome,
            "aReleased": released("A"),
            "bReleased": wasReleased(dbPath("B"))
        ]
    case "delete":
        let a = startHeld(module)
        var deleted: Any = "pending"
        let done = DispatchSemaphore(value: 0)
        module.deleteWalletDatabase({ value in
            deleted = value ?? NSNull()
            done.signal()
        }, reject: { _, _, _ in done.signal() })
        waitOrFail(done, "deleteWalletDatabase")
        finishHeld(a)
        report = ["a": a.outcome, "deleted": deleted, "aReleased": released("A")]
    case "close", "close-other":
        let b = InitCall(module, "B")
        waitOrFail(b.settled, "B")
        let a = startHeld(module)
        let closed = closeDatabase(module, mode == "close" ? "B.db" : "C.db")
        finishHeld(a)
        report = ["a": a.outcome, "closed": closed]
    case "invalidate":
        let a = startHeld(module)
        module.invalidate()
        finishHeld(a)
        report = ["a": a.outcome, "aReleased": released("A")]
    default:
        print("{\\"error\\":\\"unknown scenario \\(mode)\\"}")
        exit(1)
    }
    return report.merging(module.state()) { first, _ in first }
}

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
    'iOS CashuDevKitModule initializeWallet races (compiled, macOS only)',
    () => {
        let dir: string;
        let binary: string;

        beforeAll(() => {
            dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cashu-init-gen-'));
            const harness = path.join(dir, 'harness.swift');
            binary = path.join(dir, 'harness');
            fs.writeFileSync(harness, SWIFT_HARNESS(extractModule()));
            execFileSync('xcrun', ['swiftc', harness, '-o', binary], {
                stdio: 'pipe'
            });
        }, 180000);

        afterAll(() => {
            if (dir) fs.rmSync(dir, { recursive: true, force: true });
        });

        const run = (mode: string) =>
            JSON.parse(
                execFileSync(binary, [mode], {
                    encoding: 'utf8',
                    stdio: ['ignore', 'pipe', 'pipe']
                })
            );

        const opened = (wallet: string) => ({
            open: wallet,
            repo: wallet,
            db: wallet,
            initialized: true
        });
        const closed = {
            open: null,
            repo: null,
            db: null,
            initialized: false
        };

        it('opens a wallet when nothing else happens', () => {
            expect(run('single')).toEqual({ a: 'resolved', ...opened('A') });
        });

        it('opens the second of two wallets opened one after the other', () => {
            expect(run('sequential')).toEqual({
                a: 'resolved',
                b: 'resolved',
                aReleased: true,
                ...opened('B')
            });
        });

        it('keeps the later wallet open when the earlier call finishes last', () => {
            expect(run('overtaken')).toEqual({
                a: 'rejected:INIT_SUPERSEDED',
                b: 'resolved',
                aReleased: true,
                bReleased: false,
                ...opened('B')
            });
        });

        it('does not open a wallet after deleteWalletDatabase', () => {
            expect(run('delete')).toEqual({
                a: 'rejected:INIT_SUPERSEDED',
                deleted: false,
                aReleased: true,
                ...closed
            });
        });

        it('does not open a wallet after closeWalletDatabase closed the open one', () => {
            expect(run('close')).toEqual({
                a: 'rejected:INIT_SUPERSEDED',
                closed: true,
                ...closed
            });
        });

        it("leaves a pending open alone when closeWalletDatabase names another wallet's file", () => {
            expect(run('close-other')).toEqual({
                a: 'resolved',
                closed: false,
                ...opened('A')
            });
        });

        it('does not open a wallet after invalidate', () => {
            expect(run('invalidate')).toEqual({
                a: 'rejected:INIT_SUPERSEDED',
                aReleased: true,
                ...closed
            });
        });
    }
);
