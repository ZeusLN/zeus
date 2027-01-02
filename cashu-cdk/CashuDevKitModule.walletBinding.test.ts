import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Queued async operations in CashuDevKitModule must bind to the wallet
// repository and currency unit present when the bridge accepts the call,
// rather than discarding getInitializedRepo and reading self.repo / this.repo
// inside the async Task or coroutine after a wallet switch
// (project-loupe/audit-zeus#34, LUP-35144).

const IOS_SOURCE = fs.readFileSync(
    path.join(__dirname, '../ios/CashuDevKit/CashuDevKitModule.swift'),
    'utf8'
);
const ANDROID_SOURCE = fs.readFileSync(
    path.join(
        __dirname,
        '../android/app/src/main/java/com/zeus/cashudevkit/CashuDevKitModule.kt'
    ),
    'utf8'
);

const between = (source: string, start: string, end: string) => {
    const from = source.indexOf(start);
    expect(from).toBeGreaterThanOrEqual(0);
    const to = source.indexOf(end, from + start.length);
    expect(to).toBeGreaterThan(from);
    return source.slice(from, to);
};

const swiftMethod = (name: string) => {
    const start = IOS_SOURCE.indexOf(`    func ${name}(`);
    expect(start).toBeGreaterThanOrEqual(0);
    const rest = IOS_SOURCE.slice(start);
    const next = rest.slice(1).search(/\n {4}(?:@objc|private func |func )/);
    return next === -1 ? rest : rest.slice(0, next + 1);
};

const kotlinMethod = (name: string) => {
    const start = ANDROID_SOURCE.indexOf(`    fun ${name}(`);
    expect(start).toBeGreaterThanOrEqual(0);
    const rest = ANDROID_SOURCE.slice(start);
    const next = rest
        .slice(1)
        .search(
            /\n {4}(?:@ReactMethod|private fun |private suspend fun |fun )/
        );
    return next === -1 ? rest : rest.slice(0, next + 1);
};

const GET_WALLET_CALLERS = [
    'createMintQuote',
    'checkMintQuote',
    'mintExternal',
    'mint',
    'createMeltQuote',
    'checkMeltQuote',
    'melt',
    'meltPartial',
    'prepareSend',
    'receive',
    'restore',
    'restoreFromSeed',
    'recoverIncompleteSagas',
    'checkProofsState',
    'createMintBolt12Quote',
    'createMeltBolt12Quote',
    'createMeltHumanReadableQuote'
];

describe('iOS CashuDevKitModule queued operation wallet binding (source scan)', () => {
    it('requires expectedRepo and unit in getWallet and checks self.repo === expectedRepo before reading cache or inserting', () => {
        const fn = between(
            IOS_SOURCE,
            'private func getWallet(',
            'private var currentDbPath'
        );
        expect(fn).toContain('forRepo repo: WalletRepository');
        expect(fn).toContain('unit: CurrencyUnit');
        expect(fn).toContain('guard isInitialized, self.repo === repo');
        expect(fn).not.toContain('self.repo ?');
        expect(fn).not.toContain('walletQueue.sync { walletUnit }');
    });

    it.each(GET_WALLET_CALLERS)(
        '%s captures wallet synchronously before Task and passes it to getWallet',
        (name) => {
            const body = swiftMethod(name);
            const captureIdx = body.indexOf(
                'captureInitializedWallet(reject: reject)'
            );
            const taskIdx = body.indexOf('Task {');
            const getWalletIdx = body.indexOf(
                'forRepo: capturedRepo, unit: capturedUnit'
            );
            expect(captureIdx).toBeGreaterThan(-1);
            expect(taskIdx).toBeGreaterThan(captureIdx);
            expect(getWalletIdx).toBeGreaterThan(taskIdx);
            expect(body).not.toContain('getInitializedRepo(reject: reject)');
        }
    );

    it('guards preparedSends insertion in prepareSend with self.repo === capturedRepo', () => {
        const body = swiftMethod('prepareSend');
        const checkIdx = body.indexOf(
            'guard self.isInitialized, self.repo === capturedRepo else'
        );
        const insertIdx = body.indexOf('self.preparedSends[preparedId]');
        expect(checkIdx).toBeGreaterThan(-1);
        expect(insertIdx).toBeGreaterThan(checkIdx);
    });

    it('guards removeProofs against a wallet switch before updateProofs', () => {
        const body = swiftMethod('removeProofs');
        const taskIdx = body.indexOf('Task {');
        const checkIdx = body.indexOf(
            'self.isInitialized && self.repo === capturedRepo'
        );
        const updateIdx = body.indexOf('db.updateProofs(');
        expect(checkIdx).toBeGreaterThan(taskIdx);
        expect(updateIdx).toBeGreaterThan(checkIdx);
    });
});

describe('Android CashuDevKitModule queued operation wallet binding (source scan)', () => {
    it('requires expectedRepo and expectedUnit in getWallet and checks repo === expectedRepo under handleLock', () => {
        const fn = between(
            ANDROID_SOURCE,
            'private suspend fun getWallet(',
            '@Volatile'
        );
        expect(fn).toContain('currentRepo: WalletRepository');
        expect(fn).toContain('expectedUnit: CurrencyUnit');
        expect(fn).toContain('if (!isInitialized || repo !== currentRepo)');
        expect(fn).toContain('if (isInitialized && repo === currentRepo)');
        expect(fn).not.toContain('val currentRepo = repo');
    });

    it.each(GET_WALLET_CALLERS)(
        '%s captures wallet synchronously before scope.launch and passes it to getWallet',
        (name) => {
            const body = kotlinMethod(name);
            const captureIdx = body.indexOf(
                'captureInitializedWallet(promise)'
            );
            const launchIdx = body.indexOf('scope.launch');
            const expectedCall =
                name === 'receive'
                    ? 'getWallet(token.mintUrl().url, capturedRepo, capturedUnit)'
                    : 'getWallet(mintUrl, capturedRepo, capturedUnit)';
            const getWalletIdx = body.indexOf(expectedCall);
            expect(captureIdx).toBeGreaterThan(-1);
            expect(launchIdx).toBeGreaterThan(captureIdx);
            expect(getWalletIdx).toBeGreaterThan(launchIdx);
            expect(body).not.toContain('getInitializedRepo(promise)');
        }
    );

    it('guards preparedSends insertion in prepareSend under handleLock and destroys stale handles', () => {
        const body = kotlinMethod('prepareSend');
        const checkIdx = body.indexOf(
            'if (isInitialized && repo === capturedRepo)'
        );
        const insertIdx = body.indexOf('preparedSends[preparedId] = prepared');
        const destroyIdx = body.indexOf('destroyHandles(listOf(prepared))');
        expect(checkIdx).toBeGreaterThan(-1);
        expect(insertIdx).toBeGreaterThan(checkIdx);
        expect(destroyIdx).toBeGreaterThan(insertIdx);
    });

    it('captures db and repo synchronously in removeProofs and rechecks before updateProofs', () => {
        const body = kotlinMethod('removeProofs');
        const lockIdx = body.indexOf('val captured = synchronized(handleLock)');
        const launchIdx = body.indexOf('scope.launch');
        const checkIdx = body.indexOf(
            'isInitialized && repo === capturedRepo && db === capturedDb'
        );
        const updateIdx = body.indexOf('capturedDb.updateProofs(');
        expect(lockIdx).toBeGreaterThan(-1);
        expect(launchIdx).toBeGreaterThan(lockIdx);
        expect(checkIdx).toBeGreaterThan(launchIdx);
        expect(updateIdx).toBeGreaterThan(checkIdx);
        expect(body).not.toContain('db!!');
    });
});

// Compiled Swift harness: extracts captureInitializedWallet, getWallet,
// prepareSend, melt, meltPartial, and confirmSend from CashuDevKitModule.swift
// and executes wallet-switch interleavings against stub CDK types. Skipped on
// Linux CI where swiftc and the macOS SDK are absent.
const hasSwiftc = (() => {
    if (process.platform !== 'darwin') return false;
    try {
        execFileSync('xcrun', ['--find', 'swiftc'], { stdio: 'pipe' });
        return true;
    } catch {
        return false;
    }
})();

const buildSwiftHarness = () => {
    const helpers = between(
        IOS_SOURCE,
        '    private func captureInitializedWallet(',
        '    private var currentDbPath'
    );
    const meltAndSend = between(
        IOS_SOURCE,
        '    @objc(melt:quoteId:resolver:rejecter:)',
        '    @objc(receive:optionsJson:resolver:rejecter:)'
    );

    // Strip @objc(...) attributes for standalone macOS swiftc compilation
    const clean = (code: string) => code.replace(/@objc\([^)]*\)\n/g, '');

    return `
import Foundation

typealias RCTPromiseResolveBlock = (Any?) -> Void
typealias RCTPromiseRejectBlock = (String?, String?, Error?) -> Void

enum CurrencyUnit { case sat }
struct MintUrl: Hashable { let url: String }
enum TestHook {
    static var beforeLookup: (() -> Void)?
}
struct Amount {
    let value: UInt64
    init(value: UInt64) {
        self.value = value
        TestHook.beforeLookup?()
    }
}
enum PaymentMethod { case bolt11 }
enum MeltOptions { case mpp(amount: Amount) }
enum SplitTarget { case none }
enum P2pkLockedProofSendMode { case swap }
struct SpendingConditions {}
enum SendKind {
    case onlineExact
    case offlineExact
    case onlineTolerance(tolerance: Amount)
    case offlineTolerance(tolerance: Amount)
}
struct SendOptions {
    let memo: String?
    let conditions: SpendingConditions?
    let amountSplitTarget: SplitTarget
    let sendKind: SendKind
    let includeFee: Bool
    let useP2bk: Bool
    let maxProofs: UInt32?
    let metadata: [String: String]
    let p2pkSigningKeys: [String]
    let p2pkLockedProofSendMode: P2pkLockedProofSendMode
}
enum FfiError: Error {
    case Internal(errorMessage: String)
}
struct MeltQuote {
    let id: String
    let feeReserve: Amount
    let expiry: UInt64
}
struct Melted { let owner: String }
struct Token { let owner: String }

class PreparedSend {
    let owner: String
    let id: String
    let amt: UInt64
    var confirmed = false
    init(owner: String, id: String, amt: UInt64) {
        self.owner = owner; self.id = id; self.amt = amt
    }
    func operationId() -> String { id }
    func amount() -> Amount { Amount(value: amt) }
    func fee() -> Amount { Amount(value: 0) }
    func confirm(memo: String?) async throws -> Token {
        confirmed = true
        return Token(owner: owner)
    }
}

class PreparedMelt {
    let wallet: Wallet
    init(wallet: Wallet) { self.wallet = wallet }
    func confirm() async throws -> Melted {
        wallet.melts += 1
        return Melted(owner: wallet.owner)
    }
}

class Wallet {
    let owner: String
    let mintUrl: String
    var preparedCount = 0
    var melts = 0
    var beforePrepareSendFinish: (() -> Void)?
    init(owner: String, mintUrl: String) { self.owner = owner; self.mintUrl = mintUrl }
    func prepareSend(amount: Amount, options: SendOptions) async throws -> PreparedSend {
        preparedCount += 1
        beforePrepareSendFinish?()
        return PreparedSend(owner: owner, id: "prep-\\(owner)-\\(preparedCount)", amt: amount.value)
    }
    func meltQuote(method: PaymentMethod, request: String, options: MeltOptions?, extra: String?) async throws -> MeltQuote {
        return MeltQuote(id: "mq-\\(owner)", feeReserve: Amount(value: 1), expiry: 9999)
    }
    func prepareMelt(quoteId: String) async throws -> PreparedMelt {
        return PreparedMelt(wallet: self)
    }
}

class WalletRepository {
    let name: String
    var createdMints: [String] = []
    private var map: [String: Wallet] = [:]
    var onWalletCreated: ((Wallet) -> Void)?
    init(name: String) { self.name = name }
    func getWallet(mintUrl: MintUrl, unit: CurrencyUnit) async throws -> Wallet {
        if let w = map[mintUrl.url] { return w }
        throw FfiError.Internal(errorMessage: "not found")
    }
    func createWallet(mintUrl: MintUrl, unit: CurrencyUnit, targetProofCount: UInt32?) async throws {
        createdMints.append(mintUrl.url)
        let w = Wallet(owner: name, mintUrl: mintUrl.url)
        onWalletCreated?(w)
        map[mintUrl.url] = w
    }
}

class TestModule {
    var repo: WalletRepository?
    var walletUnit: CurrencyUnit = .sat
    var wallets: [String: Wallet] = [:]
    var preparedSends: [String: PreparedSend] = [:]
    var isInitialized: Bool = false
    let walletQueue = DispatchQueue(label: "test.cashu.wallet")
    func switchTo(_ next: WalletRepository) {
        walletQueue.sync {
            self.repo = next
            self.walletUnit = .sat
            self.wallets.removeAll()
            self.preparedSends.removeAll()
            self.isInitialized = true
        }
    }

    private func makeP2PKValidationError(_ msg: String) -> Error {
        FfiError.Internal(errorMessage: msg)
    }
    private func parseP2PKConditions(from dict: [String: Any]) throws -> SpendingConditions {
        SpendingConditions()
    }
    private func mapFfiError(_ error: FfiError) -> (String, String) {
        switch error { case .Internal(let msg): return ("INTERNAL_ERROR", msg) }
    }
    private func encodeMelted(_ melted: Melted) -> [String: Any] { ["owner": melted.owner] }
    private func encodeToken(_ token: Token) async throws -> [String: Any] { ["owner": token.owner] }
    private func encodeToJson(_ obj: [String: Any]) -> String {
        let data = try! JSONSerialization.data(withJSONObject: obj)
        return String(data: data, encoding: .utf8)!
    }

${clean(helpers)}
${clean(meltAndSend)}
}

func run() {
    let mint = "https://mint.example.com"

    // 1. Queued prepareSend on A paused before getWallet while B opens
    do {
        let mod = TestModule()
        let repoA = WalletRepository(name: "A")
        let repoB = WalletRepository(name: "B")
        mod.switchTo(repoA)

        let entered = DispatchSemaphore(value: 0)
        let release = DispatchSemaphore(value: 0)
        let settled = DispatchSemaphore(value: 0)
        var rejectedCode: String?
        var resolvedValue: Any?
        TestHook.beforeLookup = {
            entered.signal()
            release.wait()
        }

        mod.prepareSend(mint, amount: NSNumber(value: 100), optionsJson: nil,
            resolve: { val in resolvedValue = val; settled.signal() },
            reject: { code, _, _ in rejectedCode = code; settled.signal() })

        assert(entered.wait(timeout: .now() + 5) == .success, "prepareSend did not reach hook")
        TestHook.beforeLookup = nil
        mod.switchTo(repoB)
        release.signal()
        assert(settled.wait(timeout: .now() + 5) == .success, "prepareSend did not settle")

        assert(resolvedValue == nil, "stale prepareSend resolved unexpectedly")
        assert(rejectedCode != nil, "stale prepareSend did not reject")
        assert(repoB.createdMints.isEmpty, "stale prepareSend touched B repo: \\(repoB.createdMints)")
        assert(mod.walletQueue.sync { mod.preparedSends.isEmpty }, "stale prepareSend inserted into preparedSends")
    }

    // 2. Queued meltPartial on A paused before getWallet while B opens
    do {
        let mod = TestModule()
        let repoA = WalletRepository(name: "A")
        let repoB = WalletRepository(name: "B")
        mod.switchTo(repoA)

        let entered = DispatchSemaphore(value: 0)
        let release = DispatchSemaphore(value: 0)
        let settled = DispatchSemaphore(value: 0)
        var resolvedValue: Any?
        TestHook.beforeLookup = {
            entered.signal()
            release.wait()
        }

        mod.meltPartial(mint, bolt11: "lnbc1...", mppAmountMsat: NSNumber(value: 1000),
            resolve: { val in resolvedValue = val; settled.signal() },
            reject: { _, _, _ in settled.signal() })

        assert(entered.wait(timeout: .now() + 5) == .success, "meltPartial did not reach hook")
        TestHook.beforeLookup = nil
        mod.switchTo(repoB)
        release.signal()
        assert(settled.wait(timeout: .now() + 5) == .success, "meltPartial did not settle")

        assert(resolvedValue == nil, "stale meltPartial resolved unexpectedly")
        assert(repoB.createdMints.isEmpty, "stale meltPartial touched B repo")
    }

    // 3. Wallet switches after getWallet returns A, right before preparedSends insert
    do {
        let mod = TestModule()
        let repoA = WalletRepository(name: "A")
        let repoB = WalletRepository(name: "B")
        repoA.onWalletCreated = { w in
            w.beforePrepareSendFinish = {
                mod.switchTo(repoB)
            }
        }
        mod.switchTo(repoA)

        let settled = DispatchSemaphore(value: 0)
        var resolvedValue: Any?
        mod.prepareSend(mint, amount: NSNumber(value: 50), optionsJson: nil,
            resolve: { val in resolvedValue = val; settled.signal() },
            reject: { _, _, _ in settled.signal() })

        assert(settled.wait(timeout: .now() + 5) == .success, "prepareSend did not settle")
        assert(resolvedValue == nil, "prepareSend resolved after switch before insert")
        assert(mod.walletQueue.sync { mod.preparedSends.isEmpty }, "stale prepareSend left entry in preparedSends")
    }

    // 4. Normal prepareSend + confirmSend on active wallet B succeeds
    do {
        let mod = TestModule()
        let repoB = WalletRepository(name: "B")
        mod.switchTo(repoB)

        let prepDone = DispatchSemaphore(value: 0)
        var prepJson: String?
        mod.prepareSend(mint, amount: NSNumber(value: 25), optionsJson: nil,
            resolve: { val in prepJson = val as? String; prepDone.signal() },
            reject: { code, msg, _ in fatalError("prepareSend failed: \\(code ?? "") \\(msg ?? "")") })
        assert(prepDone.wait(timeout: .now() + 5) == .success)
        let dict = try! JSONSerialization.jsonObject(with: prepJson!.data(using: .utf8)!) as! [String: Any]
        let prepId = dict["id"] as! String

        let confDone = DispatchSemaphore(value: 0)
        var tokenJson: String?
        mod.confirmSend(prepId, memo: nil,
            resolve: { val in tokenJson = val as? String; confDone.signal() },
            reject: { code, msg, _ in fatalError("confirmSend failed: \\(code ?? "") \\(msg ?? "")") })
        assert(confDone.wait(timeout: .now() + 5) == .success)
        assert(tokenJson!.contains("\\"B\\""), "confirmSend did not return B token: \\(tokenJson!)")
    }

    print("SWIFT_HARNESS_OK")
}

run()
`;
};

(hasSwiftc ? describe : describe.skip)(
    'iOS CashuDevKitModule queued operation wallet binding (compiled, macOS only)',
    () => {
        it('rejects queued prepareSend and meltPartial after a wallet switch without touching wallet B', () => {
            const dir = fs.mkdtempSync(
                path.join(os.tmpdir(), 'cashu-wallet-bind-')
            );
            try {
                const swiftFile = path.join(dir, 'harness.swift');
                const binary = path.join(dir, 'harness');
                fs.writeFileSync(swiftFile, buildSwiftHarness());
                execFileSync('xcrun', ['swiftc', swiftFile, '-o', binary], {
                    stdio: 'pipe',
                    timeout: 60000
                });
                const output = execFileSync(binary, [], {
                    encoding: 'utf8',
                    timeout: 15000
                });
                expect(output.trim()).toBe('SWIFT_HARNESS_OK');
            } finally {
                fs.rmSync(dir, { recursive: true, force: true });
            }
        }, 60000);
    }
);
