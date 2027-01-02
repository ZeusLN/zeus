import Foundation
import CommonCrypto
import CashuDevKit
import ZeusCashuRestore

/// CashuDevKit Native Module for React Native
/// Provides bridge to CDK FFI bindings
///
/// CDK 0.15+ replaced the MultiMintWallet with a WalletRepository plus
/// per-mint Wallet objects, and one-shot melts with a two-phase
/// prepare/confirm flow. This module adapts the new API behind the
/// pre-existing bridge contract: method names, parameters and resolved
/// JSON shapes are unchanged from the 0.14.x module.
@objc(CashuDevKitModule)
class CashuDevKitModule: RCTEventEmitter {

    // MARK: - Properties

    private var repo: WalletRepository?
    private var db: WalletDatabase?
    private var walletUnit: CurrencyUnit = .sat
    private var wallets: [String: Wallet] = [:]
    private var preparedSends: [String: PreparedSend] = [:]
    private var isInitialized: Bool = false

    // Serial queue for thread-safe access to the properties above
    private let walletQueue = DispatchQueue(label: "app.zeusln.cashudevkit.wallet")

    // High-signal file logging for diagnostics. cdk-ffi exposes no logger hook
    // and its Rust internals emit nothing capturable, so we record ZEUS-side
    // events (which op ran + mapped FFI errors) to a file the Diagnostics tool
    // can tail. Reuses the LogFileObserver tail helper from the LDK module.
    private let logQueue = DispatchQueue(label: "app.zeusln.cashudevkit.log")
    private var writesSinceTrimCheck = CashuDevKitModule.trimCheckInterval
    private let logDateFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd HH:mm:ss.SSS"
        f.locale = Locale(identifier: "en_US_POSIX")
        return f
    }()

    // Cap the log's disk footprint: trimmed back to trimToBytes once the file
    // passes maxLogBytes, checked on the first write and every
    // trimCheckInterval writes thereafter. The tail readers only ever look at
    // the last 256KB anyway.
    private static let maxLogBytes: UInt64 = 2 * 1024 * 1024
    private static let trimToBytes: UInt64 = 256 * 1024
    private static let trimCheckInterval = 256

    // MARK: - Module Setup

    @objc
    override static func moduleName() -> String! {
        return "CashuDevKitModule"
    }

    @objc
    override static func requiresMainQueueSetup() -> Bool {
        return false
    }

    // MARK: - Helper Methods

    /// Parse P2PK spending conditions from JSON dictionary. Throws instead of
    /// returning nil for anything it cannot convert: nil means "no
    /// conditions" to CDK and would mint or send an unlocked token.
    private func parseP2PKConditions(from json: [String: Any]) throws -> SpendingConditions {
        let kind = json["kind"] as? String
        guard kind == "P2PK" else {
            throw makeP2PKValidationError(
                "Unsupported spending condition kind: \(kind ?? "none")"
            )
        }
        guard let condData = json["data"] as? [String: Any],
              let pubkey = condData["pubkey"] as? String,
              !pubkey.isEmpty else {
            throw makeP2PKValidationError("P2PK spending conditions require a pubkey")
        }

        // An unknown field (e.g. a camelCase numSigs) is rejected rather than
        // ignored, which would lock to fewer signers than the caller wrote.
        let knownKeys: Set<String> = [
            "pubkey", "locktime", "pubkeys", "refund_keys",
            "num_sigs", "num_sigs_refund", "sig_flag"
        ]
        if let unknownKey = condData.keys.sorted().first(where: { !knownKeys.contains($0) }) {
            throw makeP2PKValidationError("Unsupported P2PK field: \(unknownKey)")
        }

        // NUT-11 tags must be omitted entirely when they don't apply. Emitting
        // them with a value of 0 (`["locktime", "0"]`, `["n_sigs", "0"]`,
        // `["n_sigs_refund", "0"]`) produces tokens that mints such as CDK
        // refuse to redeem, and a zero locktime marks the lock as already
        // expired.
        let locktime = try optionalPositiveUInt64(from: condData, key: "locktime")
        let numSigs = try optionalPositiveUInt64(from: condData, key: "num_sigs")
        let numSigsRefund = try optionalPositiveUInt64(from: condData, key: "num_sigs_refund")

        let pubkeys = try optionalKeyList(from: condData, key: "pubkeys")
        let refundKeys = try optionalKeyList(from: condData, key: "refund_keys")

        // A present but unrecognised sig_flag is rejected rather than read as
        // SigInputs, so the lock is never weaker than the caller asked for.
        let sigFlag: UInt8
        switch condData["sig_flag"] {
        case nil, is NSNull:
            sigFlag = 0
        case let flag as String where flag == "SigInputs":
            sigFlag = 0
        case let flag as String where flag == "SigAll":
            sigFlag = 1
        case let other?:
            throw makeP2PKValidationError("Unsupported sig_flag: \(other)")
        }

        // NUT-11: "If n_sigs or n_sigs_refund ... exceeds the total number of
        // keys in its pathway, the P2PK secret is malformed and the Proof
        // MUST be rejected as unspendable." The mint only enforces this at
        // redemption time, so an out-of-range value here would otherwise
        // silently mint a token nobody can ever fully sign for. Main pathway
        // has `1 (pubkey) + pubkeys.count` possible signers; refund pathway
        // has `refundKeys.count`. Compared in the unsigned domain rather
        // than via Int(numSigs), which traps at runtime when numSigs
        // exceeds Int64.max - reachable through optionalPositiveUInt64's
        // string-parsing path - turning a malformed payload into a crash
        // instead of a rejected promise.
        let maxMainSigs = 1 + pubkeys.count
        if let numSigs, numSigs > UInt64(maxMainSigs) {
            throw makeP2PKValidationError(
                "num_sigs (\(numSigs)) exceeds the number of available pubkeys (\(maxMainSigs))"
            )
        }
        if let numSigsRefund, numSigsRefund > UInt64(refundKeys.count) {
            throw makeP2PKValidationError(
                "num_sigs_refund (\(numSigsRefund)) exceeds the number of available refund_keys (\(refundKeys.count))"
            )
        }

        let conditions = Conditions(
            locktime: locktime,
            pubkeys: pubkeys,
            refundKeys: refundKeys,
            numSigs: numSigs,
            sigFlag: sigFlag,
            numSigsRefund: numSigsRefund
        )

        return .p2pk(pubkey: pubkey, conditions: conditions)
    }

    private func makeP2PKValidationError(_ message: String) -> NSError {
        NSError(
            domain: "CashuDevKitModule.P2PK",
            code: 1,
            userInfo: [NSLocalizedDescriptionKey: message]
        )
    }

    /// Returns the value at `key` only when it is a positive integer, so that
    /// optional NUT-11 tags stay absent instead of being serialized as 0.
    /// A present value that is not a non-negative integer (or a string of
    /// one) throws instead of being dropped.
    private func optionalPositiveUInt64(from json: [String: Any], key: String) throws -> UInt64? {
        guard let raw = json[key], !(raw is NSNull) else {
            return nil
        }

        var value: UInt64?
        if let string = raw as? String {
            value = UInt64(string)
        } else if let number = raw as? NSNumber,
                  CFGetTypeID(number) != CFBooleanGetTypeID() {
            // Checked through CoreFoundation because a JSON 0 or 1 also
            // matches `is Bool` once bridged.
            value = UInt64(exactly: number.doubleValue)
        }
        guard let value else {
            throw makeP2PKValidationError("\(key) must be a non-negative integer")
        }
        return value > 0 ? value : nil
    }

    /// Reads an optional array of hex pubkeys. Every entry must be a
    /// non-empty string: dropping a bad entry would change which keys the
    /// lock names.
    private func optionalKeyList(from json: [String: Any], key: String) throws -> [String] {
        guard let raw = json[key], !(raw is NSNull) else {
            return []
        }
        guard let entries = raw as? [Any] else {
            throw makeP2PKValidationError("\(key) must be an array")
        }
        return try entries.map { entry in
            guard let pubkey = entry as? String, !pubkey.isEmpty else {
                throw makeP2PKValidationError("\(key) entries must be non-empty strings")
            }
            return pubkey
        }
    }

    private func readPositiveUInt64(from json: [String: Any], key: String) -> UInt64 {
        guard let raw = json[key] else {
            return 0
        }

        if raw is Bool {
            return 0
        }

        if let number = raw as? NSNumber {
            let value = number.int64Value
            return value > 0 ? UInt64(value) : 0
        }

        if let string = raw as? String,
           let value = UInt64(string),
           value > 0 {
            return value
        }

        return 0
    }

    private func parseMeltOptions(from optionsJson: String?) -> MeltOptions? {
        guard
            let json = optionsJson,
            let data = json.data(using: .utf8),
            let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else {
            return nil
        }

        if let mpp = parsed["mpp"] as? [String: Any] {
            let amount = readPositiveUInt64(from: mpp, key: "amount")
            if amount > 0 {
                return .mpp(amount: Amount(value: amount))
            }
        }

        if let amountless = parsed["amountless"] as? [String: Any] {
            let amountMsat = readPositiveUInt64(from: amountless, key: "amount_msat")
            if amountMsat > 0 {
                return .amountless(
                    amountMsat: Amount(value: amountMsat)
                )
            }
        }

        return nil
    }

    /// Returns the initialized wallet repository or rejects with NO_WALLET error
    private func getInitializedRepo(reject: @escaping RCTPromiseRejectBlock) -> WalletRepository? {
        let repo: WalletRepository? = walletQueue.sync {
            guard isInitialized else { return nil }
            return self.repo
        }
        guard let repo else {
            reject("NO_WALLET", "Wallet not initialized", nil)
            return nil
        }
        return repo
    }

    private func normalizeMintUrl(_ mintUrl: String) -> String {
        var url = mintUrl
        while url.hasSuffix("/") {
            url = String(url.dropLast())
        }
        return url
    }

    /// Get (or lazily create) the per-mint Wallet for a mint URL.
    ///
    /// The repository only creates an in-memory Wallet handle here; no
    /// network request is made until the wallet is used. Creating on
    /// demand preserves the 0.14.x MultiMintWallet behavior where
    /// receive/restore operated with allowUntrusted: true.
    private func getWallet(_ mintUrl: String) async throws -> Wallet {
        let normalized = normalizeMintUrl(mintUrl)
        if let cached = walletQueue.sync(execute: { wallets[normalized] }) {
            return cached
        }

        guard let repo = walletQueue.sync(execute: { isInitialized ? self.repo : nil }) else {
            throw FfiError.Internal(errorMessage: "Wallet not initialized")
        }

        let url = MintUrl(url: normalized)
        let unit = walletQueue.sync { walletUnit }
        // Try the (URL, unit)-keyed lookup first and only create on a miss:
        // creating unconditionally would overwrite a wallet configured by
        // addMint (e.g. a custom targetProofCount) with a default-config
        // handle. The FFI does not expose the unit-keyed hasWallet, so a
        // failed get is the miss signal; createWallet is a no-network map
        // insert, and a concurrent double-create is a benign same-config
        // overwrite
        let wallet: Wallet
        do {
            wallet = try await repo.getWallet(mintUrl: url, unit: unit)
        } catch {
            try await repo.createWallet(mintUrl: url, unit: unit, targetProofCount: nil)
            wallet = try await repo.getWallet(mintUrl: url, unit: unit)
        }
        // Insert under the queue with a staleness check: this is the one map
        // write that can land after a teardown drained the map (the repo was
        // read before the create above, outside the queue), and an
        // unconditional insert would park an orphaned Wallet - keeping the
        // closed database alive via its own reference - in the map until the
        // next initializeWallet drains it. The insert is also first-wins:
        // two callers racing the first access to the same mint both reach
        // here with a fresh handle, and an overwrite would drop the earlier
        // one out of teardown's reach (the loser here is simply released by
        // ARC)
        let winner = walletQueue.sync { () -> Wallet? in
            guard self.repo === repo else { return nil }
            if let existing = wallets[normalized] { return existing }
            wallets[normalized] = wallet
            return wallet
        }
        guard let winner = winner else {
            throw FfiError.Internal(errorMessage: "Wallet not initialized")
        }
        return winner
    }

    private var currentDbPath: String?

    private func getDatabasePath(for mnemonic: String) -> String {
        let paths = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)
        let appSupport = paths[0]

        // Ensure directory exists
        try? FileManager.default.createDirectory(at: appSupport, withIntermediateDirectories: true)

        // Hash the mnemonic to create a unique, deterministic filename per wallet
        let data = Data(mnemonic.utf8)
        var hash = [UInt8](repeating: 0, count: Int(CC_SHA256_DIGEST_LENGTH))
        _ = data.withUnsafeBytes { CC_SHA256($0.baseAddress, CC_LONG(data.count), &hash) }
        let hashHex = hash.prefix(8).map { String(format: "%02x", $0) }.joined()

        let dbPath = appSupport.appendingPathComponent("cashu_wallet_\(hashHex).db")
        return dbPath.path
    }

    /// Hardens a Cashu proof database file at rest. Proofs are bearer assets, so
    /// the plaintext SQLite file must not leave the device via iCloud/iTunes
    /// backup, and should be encrypted by the OS when the device is locked.
    /// Applied to the main db and its WAL/SHM sidecars (guarded on existence).
    private func secureDatabaseFile(atPath path: String) {
        let fm = FileManager.default
        guard fm.fileExists(atPath: path) else { return }
        // Exclude from iCloud/iTunes backup
        do {
            var url = URL(fileURLWithPath: path)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try url.setResourceValues(values)
        } catch {
            print("CashuDevKit: isExcludedFromBackup failed for \(path): \(error)")
        }
        // At-rest protection: unreadable until first unlock after boot, which
        // protects a powered-off/stolen device without breaking background use.
        do {
            try fm.setAttributes(
                [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
                ofItemAtPath: path
            )
        } catch {
            print("CashuDevKit: setProtection failed for \(path): \(error)")
        }
    }

    private func encodeToJson(_ object: Any) -> String? {
        guard let data = try? JSONSerialization.data(withJSONObject: object) else {
            return nil
        }
        return String(data: data, encoding: .utf8)
    }

    private func parseCurrencyUnit(_ unit: String) -> CurrencyUnit {
        switch unit.lowercased() {
        case "sat":
            return .sat
        case "msat":
            return .msat
        case "usd":
            return .usd
        case "eur":
            return .eur
        default:
            return .sat
        }
    }

    private func quoteStateToString(_ state: QuoteState) -> String {
        switch state {
        case .unpaid:
            return "Unpaid"
        case .paid:
            return "Paid"
        case .pending:
            return "Pending"
        case .issued:
            return "Issued"
        @unknown default:
            return "Unknown"
        }
    }

    private func transactionStatusToString(_ status: TransactionStatus) -> String {
        switch status {
        case .pending:
            return "Pending"
        case .completed:
            return "Completed"
        case .failed:
            return "Failed"
        @unknown default:
            return "Unknown"
        }
    }

    private func currencyUnitToString(_ unit: CurrencyUnit) -> String {
        switch unit {
        case .sat:
            return "sat"
        case .msat:
            return "msat"
        case .usd:
            return "usd"
        case .eur:
            return "eur"
        case .auth:
            return "auth"
        case .custom(let unit):
            return unit
        @unknown default:
            return "sat"
        }
    }

    private func getCashuLogPath() -> String {
        let paths = FileManager.default.urls(
            for: .applicationSupportDirectory, in: .userDomainMask)
        let appSupport = paths[0]
        try? FileManager.default.createDirectory(
            at: appSupport, withIntermediateDirectories: true)
        return appSupport.appendingPathComponent("cashu.log").path
    }

    // Runs on logQueue only, which also confines writesSinceTrimCheck. Trims in
    // place (seek/write/truncate) using throwing FileHandle APIs (so ENOSPC or
    // I/O errors are caught rather than raising an uncatchable NSException) so
    // the resource values set below survive.
    private func trimLogIfNeeded(atPath path: String) {
        if writesSinceTrimCheck < Self.trimCheckInterval { return }
        guard
            let attrs = try? FileManager.default.attributesOfItem(
                atPath: path),
            let size = (attrs[.size] as? NSNumber)?.uint64Value
        else { return }
        if size <= Self.maxLogBytes {
            writesSinceTrimCheck = 0
            return
        }
        guard let fh = FileHandle(forUpdatingAtPath: path) else { return }
        defer { try? fh.close() }
        do {
            try fh.seek(toOffset: size - Self.trimToBytes)
            guard let keep = try fh.readToEnd(), !keep.isEmpty else { return }
            // Advance past the first newline so the trimmed file never begins
            // on a partial line or a split multi-byte UTF-8 sequence (which
            // would cause String(data:encoding:.utf8) in tailFile to return nil).
            let trimmed: Data
            if let newlineIdx = keep.firstIndex(of: 0x0A),
               keep.index(after: newlineIdx) < keep.endIndex {
                trimmed = keep.subdata(in: keep.index(after: newlineIdx)..<keep.endIndex)
            } else {
                trimmed = keep
            }
            try fh.seek(toOffset: 0)
            try fh.write(contentsOf: trimmed)
            try fh.truncate(atOffset: UInt64(trimmed.count))
            writesSinceTrimCheck = 0
        } catch {
            // Leave writesSinceTrimCheck high so a future write can retry.
        }
    }

    private func logToFile(_ message: String) {
        let timestamp = Date()
        logQueue.async {
            let line = "\(self.logDateFormatter.string(from: timestamp)) \(message)\n"
            guard let data = line.data(using: .utf8) else { return }
            let path = self.getCashuLogPath()
            let fm = FileManager.default
            if !fm.fileExists(atPath: path) {
                fm.createFile(atPath: path, contents: data)
                // Same at-rest posture as the wallet databases: excluded
                // from iCloud/iTunes backup, encrypted until first unlock.
                self.secureDatabaseFile(atPath: path)
                self.writesSinceTrimCheck = 1
                return
            }
            self.trimLogIfNeeded(atPath: path)
            if let fh = FileHandle(forWritingAtPath: path) {
                defer { try? fh.close() }
                do {
                    try fh.seekToEnd()
                    try fh.write(contentsOf: data)
                    self.writesSinceTrimCheck += 1
                } catch {
                    // Best-effort diagnostics logging: never abort on disk error.
                }
            }
        }
    }

    /// Map the CDK FFI error to the legacy bridge error codes that JS
    /// consumers were written against. CDK 0.15+ collapsed the previous
    /// 19 error variants into Cdk(code, message) with Cashu protocol
    /// error codes, plus Internal(message) for infrastructure errors.
    private func mapFfiError(_ error: FfiError) -> (code: String, message: String) {
        let result = mapFfiErrorRaw(error)
        let logDetail: String
        switch error {
        case let .Cdk(code, _):
            logDetail = "Cdk [\(result.code)] protocolCode=\(code)"
        case .Internal:
            logDetail = "Internal [\(result.code)]"
        case .PaymentRequestDeliveryFailed:
            logDetail = "PaymentRequestDeliveryFailed [\(result.code)]"
        @unknown default:
            logDetail = "Unknown [\(result.code)]"
        }
        // Central choke point: every FFI error passes through here, so log the
        // variant and mapped/protocol codes once for diagnostics rather than at
        // each call site. Raw errorMessage text is omitted because mint error
        // bodies, serde failures, and transport errors can echo quote IDs
        // (allowing unlocked quotes to be minted) or custom mint URLs.
        logToFile("FFI error \(logDetail)")
        return result
    }

    private func mapFfiErrorRaw(_ error: FfiError) -> (code: String, message: String) {
        switch error {
        case let .Cdk(code, errorMessage):
            return (legacyErrorCode(protocolCode: code, message: errorMessage), errorMessage)
        case let .Internal(errorMessage):
            return (legacyErrorCode(protocolCode: nil, message: errorMessage), errorMessage)
        // 0.18.0 NUT-18 transport failure; unreachable until the bridge
        // exposes preparePayRequest
        case let .PaymentRequestDeliveryFailed(_, errorMessage):
            return ("PAYMENT_FAILED", errorMessage)
        @unknown default:
            return ("UNKNOWN_ERROR", "Unknown error occurred")
        }
    }

    private func legacyErrorCode(protocolCode: UInt32?, message: String) -> String {
        if let code = protocolCode {
            switch code {
            case 10003, 11001, 11002, 11007:
                // Token verification / already spent / unbalanced / duplicate inputs
                return "INVALID_TOKEN"
            case 11005:
                return "UNIT_NOT_SUPPORTED"
            case 12001, 12002:
                return "KEYSET_UNKNOWN"
            case 20005:
                return "PAYMENT_PENDING"
            case 20000...20999:
                return "PAYMENT_FAILED"
            default:
                break
            }
        }

        let lowered = message.lowercased()
        if lowered.contains("insufficient funds") {
            return "INSUFFICIENT_FUNDS"
        }
        if lowered.contains("payment failed") {
            return "PAYMENT_FAILED"
        }
        if lowered.contains("payment pending") || lowered.contains("quote pending") {
            return "PAYMENT_PENDING"
        }
        if lowered.contains("network") || lowered.contains("connection") || lowered.contains("transport") {
            return "NETWORK_ERROR"
        }
        if lowered.contains("database") {
            return "DATABASE_ERROR"
        }
        if lowered.contains("mnemonic") {
            return "INVALID_MNEMONIC"
        }
        if lowered.contains("invalid url") {
            return "INVALID_URL"
        }
        return "GENERIC_ERROR"
    }

    private func encodeMintQuote(_ quote: MintQuote) -> [String: Any] {
        return [
            "id": quote.id,
            "amount": quote.amount?.value ?? 0,
            "unit": currencyUnitToString(quote.unit),
            "request": quote.request,
            "state": quoteStateToString(quote.state),
            "expiry": quote.expiry,
            "mint_url": quote.mintUrl.url
        ]
    }

    private func encodeMeltQuote(_ quote: MeltQuote) -> [String: Any] {
        var result: [String: Any] = [
            "id": quote.id,
            "amount": quote.amount.value,
            "unit": currencyUnitToString(quote.unit),
            "request": quote.request,
            "fee_reserve": quote.feeReserve.value,
            "state": quoteStateToString(quote.state),
            "expiry": quote.expiry
        ]
        // Upstream renamed payment_preimage to payment_proof; the bridge
        // key is part of the JS contract and keeps the old name
        if let preimage = quote.paymentProof {
            result["payment_preimage"] = preimage
        }
        // Set while a melt saga still holds the quote, which is when CDK
        // reports a melt the mint has not settled as Unpaid
        if let operation = quote.usedByOperation {
            result["used_by_operation"] = operation
        }
        return result
    }

    private func encodeMelted(_ melted: FinalizedMelt) -> [String: Any] {
        var result: [String: Any] = [
            "state": quoteStateToString(melted.state),
            "amount": melted.amount.value,
            "fee_paid": melted.feePaid.value
        ]
        if let preimage = melted.preimage {
            result["preimage"] = preimage
        }
        if let change = melted.change {
            result["change"] = change.map { encodeProof($0) }
        }
        return result
    }

    private func encodeProof(_ proof: Proof) -> [String: Any] {
        let result: [String: Any] = [
            "amount": proof.amount.value,
            "secret": proof.secret,
            "c": proof.c,
            "keyset_id": proof.keysetId
        ]
        // Witness and DLEQ are optional
        return result
    }

    private func encodeToken(_ token: Token) async throws -> [String: Any] {
        let value = try token.value()
        let mintUrl = try token.mintUrl()
        var result: [String: Any] = [
        "encoded": token.encode(),
        "value": value.value,
        "mint_url": mintUrl.url,
        "memo": token.memo() ?? "",
        "unit": token.unit().map { currencyUnitToString($0) } ?? "sat"
    ]
    do {
        // Only resolve proofs through a wallet the mint is already part
        // of; decoding a foreign token must not add its mint or contact
        // it, so read the cached keysets straight from the database
        // (0.18 removed Wallet.getMintKeysets)
        let handles: (WalletRepository, WalletDatabase)? = walletQueue.sync {
            guard isInitialized, let repo = self.repo, let db = self.db else { return nil }
            return (repo, db)
        }
        if let (repo, db) = handles {
            let normalizedUrl = MintUrl(url: normalizeMintUrl(mintUrl.url))
            if await repo.hasMint(mintUrl: normalizedUrl) {
                let keysets = try await db.getMintKeysets(mintUrl: normalizedUrl) ?? []
                let proofs = try token.proofs(mintKeysets: keysets)
                result["proofs"] = proofs.map { encodeProof($0) }
            }
        }
    } catch {
        result["proofs"] = []
    }
    return result
    }

    private func encodeKeyset(_ keyset: KeySetInfo) -> [String: Any] {
        return [
            "id": keyset.id,
            "unit": currencyUnitToString(keyset.unit),
            "active": keyset.active,
            "input_fee_ppk": keyset.inputFeePpk
        ]
    }

    // MARK: - Database Path

    @objc(getDatabasePath:rejecter:)
    func getDatabasePath(resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
        resolve(currentDbPath ?? "")
    }

    // MARK: - Wallet Management

    @objc(initializeWallet:unit:resolver:rejecter:)
    func initializeWallet(_ mnemonic: String, unit: String,
                          resolve: @escaping RCTPromiseResolveBlock,
                          reject: @escaping RCTPromiseRejectBlock) {
        logToFile("op: initializeWallet unit=\(unit)")
        Task {
            do {
                let dbPath = getDatabasePath(for: mnemonic)
                // createWalletDb returns a Rust-backed WalletDatabaseImpl,
                // which WalletStore.custom hands to Rust by cloning its
                // handle, so CDK's own database calls stay in Rust. A
                // Swift-constructed WalletSqliteDatabase would be passed as
                // a foreign callback object instead: every CDK database call
                // would round-trip through a Swift Task, and CDK's rate
                // limiter writer task could release the last reference on a
                // tokio thread, running the Swift deinit and its try! there.
                // Before CDK 0.18.3 (cashubtc/cdk#2731) that deinit freed the
                // database's owned tokio runtime inside an async context,
                // which panicked and crashed the app on wallet switch.
                //
                // The direct database calls below go through the
                // WalletDatabase protocol, which the bindings poll outside
                // tokio. That needs CDK 0.18.3 or later (cashubtc/cdk#2769):
                // before it, a transaction that failed there (removeProofs)
                // skipped its rollback and returned the connection to the
                // pool with the write lock held
                let sqliteDb = try createWalletDb(backend: .sqlite(path: dbPath))

                let currencyUnit = parseCurrencyUnit(unit)

                // Passing the same handle via WalletStore.custom keeps it
                // available for the direct database methods below
                let newRepo = try WalletRepository(
                    mnemonic: mnemonic,
                    store: .custom(db: sqliteDb)
                )

                // ARC releases the outgoing wallet's handles as soon as these
                // assignments drop the last reference, so the previous
                // SQLite connection closes here (the Kotlin module has to
                // destroy() its uniffi handles by hand - see disposeHandles).
                // preparedSends is cleared for the same reason: a send
                // prepared against the previous wallet must not outlive it.
                walletQueue.sync {
                    self.db = sqliteDb
                    self.repo = newRepo
                    self.walletUnit = currencyUnit
                    self.wallets.removeAll()
                    self.preparedSends.removeAll()
                    // Publish the path only now that these are the handles
                    // actually open: closeWalletDatabase keys its
                    // dispose-before-unlink decision off this path, so one
                    // published before construction succeeded would point
                    // the guard at a database never opened here
                    self.currentDbPath = dbPath
                    self.isInitialized = true
                }

                // Harden the freshly created proof db at rest (bearer assets):
                // exclude from backup and set file protection. WAL mode means
                // the -wal/-shm sidecars exist once migrations have run, so
                // apply after the database and repository are constructed.
                for p in [dbPath, dbPath + "-wal", dbPath + "-shm"] {
                    self.secureDatabaseFile(atPath: p)
                }

                resolve(nil)
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("INIT_ERROR", error.localizedDescription, error)
            }
        }
    }

    @objc(addMint:targetProofCount:resolver:rejecter:)
    func addMint(_ mintUrl: String, targetProofCount: NSNumber,
                 resolve: @escaping RCTPromiseResolveBlock,
                 reject: @escaping RCTPromiseRejectBlock) {
        logToFile("op: addMint")
        guard let repo = getInitializedRepo(reject: reject) else { return }

        Task {
            do {
                let url = MintUrl(url: normalizeMintUrl(mintUrl))
                // Use nil if targetProofCount is 0 or negative (sentinel for "use default")
                let count: UInt32? = targetProofCount.intValue > 0 ? targetProofCount.uint32Value : nil
                let unit = walletQueue.sync { walletUnit }
                try await repo.createWallet(mintUrl: url, unit: unit, targetProofCount: count)
                resolve(nil)
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("ADD_MINT_ERROR", error.localizedDescription, error)
            }
        }
    }

    @objc(removeMint:resolver:rejecter:)
    func removeMint(_ mintUrl: String,
                    resolve: @escaping RCTPromiseResolveBlock,
                    reject: @escaping RCTPromiseRejectBlock) {
        guard let repo = getInitializedRepo(reject: reject) else { return }

        Task {
            do {
                let normalized = normalizeMintUrl(mintUrl)
                let url = MintUrl(url: normalized)
                // load_wallets creates one wallet per supported unit, so
                // drop every unit's wallet for this mint, not just the
                // configured one: a leftover handle keeps the mint in
                // getMintUrls, and the persisted list then re-adds the
                // mint at the next boot's reconcile. Compare
                // case-insensitively since cdk canonicalizes scheme and
                // host casing. removeWallet failures are tolerated (parity
                // with the non-throwing 0.14.x removeMint)
                for wallet in await repo.getWallets()
                where wallet.mintUrl().url.lowercased() == normalized.lowercased() {
                    try? await repo.removeWallet(
                        mintUrl: wallet.mintUrl(),
                        currencyUnit: wallet.unit()
                    )
                }
                _ = walletQueue.sync { wallets.removeValue(forKey: normalized) }
                let dbHandle: WalletDatabase? = walletQueue.sync { self.db }
                if let db = dbHandle {
                    try await db.removeMint(mintUrl: url)
                } else {
                    reject(
                        "DATABASE_NOT_INITIALIZED",
                        "Database not initialized",
                        nil
                    )
                    return
                }
                resolve(nil)
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("REMOVE_MINT_ERROR", error.localizedDescription, error)
            }
        }
    }

    @objc(getMintUrls:rejecter:)
    func getMintUrls(resolve: @escaping RCTPromiseResolveBlock,
                     reject: @escaping RCTPromiseRejectBlock) {
        guard let repo = getInitializedRepo(reject: reject) else { return }

        Task {
            let wallets = await repo.getWallets()
            var seen = Set<String>()
            var urls: [String] = []
            for wallet in wallets {
                let url = wallet.mintUrl().url
                if seen.insert(url).inserted {
                    urls.append(url)
                }
            }
            resolve(urls)
        }
    }

    // MARK: - Balance Operations

    @objc(getTotalBalance:rejecter:)
    func getTotalBalance(resolve: @escaping RCTPromiseResolveBlock,
                         reject: @escaping RCTPromiseRejectBlock) {
        guard let repo = getInitializedRepo(reject: reject) else { return }

        Task {
            do {
                // getBalances() is keyed by (mint URL, unit) and load_wallets
                // creates a wallet per supported unit, so only fold this
                // wallet's unit; other units must not count toward the total
                let unit = walletQueue.sync { walletUnit }
                let balances = try await repo.getBalances()
                // CDK 0.18.1 already rejects balances whose total passes
                // the i64 range, so this sum cannot overflow today. If a
                // later CDK stops doing that, `+=` would trap here and end
                // the process at startup, so clamp instead.
                var total: UInt64 = 0
                for (key, amount) in balances where key.unit == unit {
                    let (sum, overflow) = total.addingReportingOverflow(amount.value)
                    total = overflow ? UInt64.max : sum
                }
                resolve(NSNumber(value: total))
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("BALANCE_ERROR", error.localizedDescription, error)
            }
        }
    }

    @objc(getBalances:rejecter:)
    func getBalances(resolve: @escaping RCTPromiseResolveBlock,
                     reject: @escaping RCTPromiseRejectBlock) {
        guard let repo = getInitializedRepo(reject: reject) else { return }

        Task {
            do {
                let unit = walletQueue.sync { walletUnit }
                let balances = try await repo.getBalances()
                var result: [String: UInt64] = [:]
                for (key, amount) in balances where key.unit == unit {
                    result[key.mintUrl.url, default: 0] += amount.value
                }
                resolve(encodeToJson(result))
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("BALANCE_ERROR", error.localizedDescription, error)
            }
        }
    }

    // MARK: - Mint Info

    @objc(fetchMintInfo:resolver:rejecter:)
    func fetchMintInfo(_ mintUrl: String,
                       resolve: @escaping RCTPromiseResolveBlock,
                       reject: @escaping RCTPromiseRejectBlock) {
        // fetchMintInfo uses direct HTTP - works without wallet initialization
        Task {
            do {
                // Normalize URL and construct info endpoint
                let normalizedUrl = mintUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
                let infoUrl = normalizedUrl + "/v1/info"

                guard let requestUrl = URL(string: infoUrl) else {
                    reject("INVALID_URL", "Invalid mint URL: \(mintUrl)", nil)
                    return
                }

                // Throws for a body over CashuMintHTTP.maxResponseBytes
                let response = try await CashuMintHTTP.get(requestUrl, followRedirects: true)

                // Check HTTP response status
                guard response.isSuccess, let data = response.body else {
                    reject("HTTP_ERROR", "Mint returned HTTP \(response.status)", nil)
                    return
                }

                // Parse JSON response
                guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                    reject("PARSE_ERROR", "Failed to parse mint info response", nil)
                    return
                }

                // Encode and resolve
                if let encoded = encodeToJson(json) {
                    resolve(encoded)
                } else {
                    reject("ENCODE_ERROR", "Failed to encode mint info", nil)
                }
            } catch {
                reject("NETWORK_ERROR", "Failed to fetch mint info: \(error.localizedDescription)", error)
            }
        }
    }

    @objc(getMintKeysets:resolver:rejecter:)
    func getMintKeysets(_ mintUrl: String,
                        resolve: @escaping RCTPromiseResolveBlock,
                        reject: @escaping RCTPromiseRejectBlock) {
        guard getInitializedRepo(reject: reject) != nil else { return }
        guard let db = walletQueue.sync(execute: { self.db }) else {
            reject("NO_WALLET", "Wallet not initialized", nil)
            return
        }

        Task {
            do {
                // Cached keysets from the database only. The pre-0.18
                // Wallet.getMintKeysets(filter: .all) fell back to fetching
                // from the mint when none were stored; this read returns an
                // empty list instead and never contacts the mint
                let keysets = try await db.getMintKeysets(
                    mintUrl: MintUrl(url: normalizeMintUrl(mintUrl))) ?? []
                let encoded = keysets.map { encodeKeyset($0) }
                resolve(encodeToJson(encoded))
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("KEYSETS_ERROR", error.localizedDescription, error)
            }
        }
    }

    // MARK: - Mint Quotes (Receiving)

    @objc(createMintQuote:amount:description:resolver:rejecter:)
    func createMintQuote(_ mintUrl: String, amount: NSNumber, description: String?,
                         resolve: @escaping RCTPromiseResolveBlock,
                         reject: @escaping RCTPromiseRejectBlock) {
        logToFile("op: createMintQuote amount=\(amount)")
        guard getInitializedRepo(reject: reject) != nil else { return }

        Task {
            do {
                let amt = Amount(value: amount.uint64Value)
                let wallet = try await getWallet(mintUrl)
                let quote = try await wallet.mintQuote(
                    paymentMethod: .bolt11,
                    amount: amt,
                    description: description,
                    extra: nil
                )
                resolve(encodeToJson(encodeMintQuote(quote)))
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("MINT_QUOTE_ERROR", error.localizedDescription, error)
            }
        }
    }

    @objc(checkMintQuote:quoteId:resolver:rejecter:)
    func checkMintQuote(_ mintUrl: String, quoteId: String,
                        resolve: @escaping RCTPromiseResolveBlock,
                        reject: @escaping RCTPromiseRejectBlock) {
        guard getInitializedRepo(reject: reject) != nil else { return }

        Task {
            do {
                let wallet = try await getWallet(mintUrl)
                let quote = try await wallet.checkMintQuote(quoteId: quoteId)
                resolve(encodeToJson(encodeMintQuote(quote)))
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("CHECK_MINT_QUOTE_ERROR", error.localizedDescription, error)
            }
        }
    }

    /// Check mint quote status directly from the mint's HTTP API.
    /// This bypasses the local database check and works for external quotes
    /// (e.g., quotes created by ZeusPay server).
    @objc(checkExternalMintQuote:quoteId:resolver:rejecter:)
    func checkExternalMintQuote(_ mintUrl: String, quoteId: String,
                                 resolve: @escaping RCTPromiseResolveBlock,
                                 reject: @escaping RCTPromiseRejectBlock) {
        Task {
            do {
                // Normalize mint URL and construct the quote endpoint
                let normalizedUrl = mintUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/"))

                // Security: this issues a raw HTTP GET against a mint URL that
                // originates from a ZEUS Pay socket event. Refuse cleartext and
                // internal/loopback/link-local targets so a forged event cannot
                // downgrade the fetch or drive the device into an SSRF against
                // the local network. quoteId is percent-encoded so it cannot
                // alter the request path.
                guard let baseUrl = URL(string: normalizedUrl),
                      baseUrl.scheme?.lowercased() == "https",
                      let host = baseUrl.host,
                      !CashuMintHost.isDisallowed(host)
                else {
                    reject("UNSAFE_MINT_URL", "Refusing to contact non-HTTPS or internal mint host: \(mintUrl)", nil)
                    return
                }

                // Path-segment encoding, not path encoding: .urlPathAllowed
                // is scoped to a whole path so it permits "/", which would
                // let a forged quoteId traverse to a different endpoint.
                // Subtract it to match Android's URLEncoder behavior, and
                // fail closed instead of falling back to the raw id.
                let segmentAllowed = CharacterSet.urlPathAllowed
                    .subtracting(CharacterSet(charactersIn: "/"))
                guard let encodedQuoteId = quoteId.addingPercentEncoding(
                    withAllowedCharacters: segmentAllowed
                ) else {
                    reject("INVALID_QUOTE_ID", "Quote id cannot be percent-encoded", nil)
                    return
                }
                let quoteUrlStr = "\(normalizedUrl)/v1/mint/quote/bolt11/\(encodedQuoteId)"

                guard let quoteUrl = URL(string: quoteUrlStr) else {
                    reject("INVALID_URL", "Invalid mint URL: \(mintUrl)", nil)
                    return
                }

                // Redirects are not followed, so a 3xx is rejected below.
                // The scheme and host check above runs once, on this URL. A
                // followed redirect would go to a destination it never saw:
                // a loopback or LAN address, or plain HTTP. CDK's own mint
                // transport does not follow redirects either.
                // Throws for a body over CashuMintHTTP.maxResponseBytes.
                let response = try await CashuMintHTTP.get(quoteUrl, followRedirects: false)

                // Check HTTP response status
                guard response.isSuccess, let data = response.body else {
                    reject("HTTP_ERROR", "Mint returned HTTP \(response.status): \(response.errorText)", nil)
                    return
                }

                // Parse JSON response
                guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                    reject("PARSE_ERROR", "Failed to parse mint quote response", nil)
                    return
                }

                // Parse the response according to NUT-04 spec
                var result: [String: Any] = [
                    "id": json["quote"] as? String ?? quoteId,
                    "amount": json["amount"] as? Int ?? 0,
                    "request": json["request"] as? String ?? "",
                    "state": json["state"] as? String ?? "Unknown",
                    "expiry": json["expiry"] as? Int ?? 0,
                    "mint_url": mintUrl
                ]

                // Include pubkey if present (for P2PK locked quotes)
                if let pubkey = json["pubkey"] as? String {
                    result["pubkey"] = pubkey
                }

                if let encoded = encodeToJson(result) {
                    resolve(encoded)
                } else {
                    reject("ENCODE_ERROR", "Failed to encode quote response", nil)
                }
            } catch {
                reject("EXTERNAL_QUOTE_ERROR", "Failed to check external quote: \(error.localizedDescription)", error)
            }
        }
    }

    /// Add an external mint quote to CDK's database.
    /// This allows minting from quotes created externally (e.g., by ZeusPay server).
    @objc(addExternalMintQuote:quoteId:amount:request:state:expiry:secretKey:resolver:rejecter:)
    func addExternalMintQuote(_ mintUrl: String, quoteId: String, amount: NSNumber,
                               request: String, state: String, expiry: NSNumber,
                               secretKey: String?,
                               resolve: @escaping RCTPromiseResolveBlock,
                               reject: @escaping RCTPromiseRejectBlock) {
        logToFile("op: addExternalMintQuote amount=\(amount)")
        let dbHandle: WalletDatabase? = walletQueue.sync {
            guard isInitialized else { return nil }
            return self.db
        }
        guard let db = dbHandle else {
            reject("NO_WALLET", "Wallet not initialized", nil)
            return
        }

        Task {
            do {
                let url = MintUrl(url: normalizeMintUrl(mintUrl))
                let amt = Amount(value: UInt64(truncating: amount))

                // Map state string to QuoteState enum
                let quoteState: QuoteState
                switch state.uppercased() {
                case "UNPAID":
                    quoteState = .unpaid
                case "PAID":
                    quoteState = .paid
                case "PENDING":
                    quoteState = .pending
                case "ISSUED":
                    quoteState = .issued
                default:
                    // Fail closed: never assume PAID for an unrecognized state.
                    reject("INVALID_QUOTE_STATE", "Unrecognized mint quote state: \(state)", nil)
                    return
                }

                // Storing a key equal to cdk's seed prefix on the quote
                // requires cdk >= 0.17.4: earlier versions claim it as a
                // legacy NpubCash key and scrub it mid-mint-saga, stranding
                // the minted funds (cashubtc/cdk#2335).
                let storedSecretKey = (secretKey?.isEmpty == false) ? secretKey : nil

                // Create the MintQuote object
                // For external quotes that are PAID, we set amountPaid = amount
                let zeroAmount = Amount(value: 0)
                func makeQuote(version: UInt32) -> MintQuote {
                    MintQuote(
                        id: quoteId,
                        amount: amt,
                        unit: .sat,
                        request: request,
                        state: quoteState,
                        expiry: UInt64(truncating: expiry),
                        mintUrl: url,
                        amountIssued: quoteState == .issued ? amt : zeroAmount,
                        amountPaid: (quoteState == .paid || quoteState == .issued) ? amt : zeroAmount,
                        // Insert as oldest-possible so any later saga update
                        // (which drops stale responses by timestamp)
                        // supersedes this externally sourced row
                        updatedAt: 0,
                        estimatedBlocks: nil,
                        paymentMethod: .bolt11,
                        secretKey: storedSecretKey,
                        usedByOperation: nil,
                        version: version
                    )
                }

                // addMintQuote is a CAS upsert: the update only applies while
                // the stored row still has the version we write, and a failed
                // mint attempt leaves the row bumped by the saga's claim.
                // Reuse the stored version (0 for a fresh insert) so retries
                // do not die with ConcurrentUpdate before minting
                let storedVersion = try await db.getMintQuote(quoteId: quoteId)?.version ?? 0
                do {
                    try await db.addMintQuote(quote: makeQuote(version: storedVersion))
                } catch {
                    // Lost the CAS race between read and write; re-read and
                    // retry once
                    let retryVersion = try await db.getMintQuote(quoteId: quoteId)?.version ?? 0
                    try await db.addMintQuote(quote: makeQuote(version: retryVersion))
                }

                resolve(true)
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("ADD_QUOTE_ERROR", error.localizedDescription, error)
            }
        }
    }

    /// Mint tokens directly from an external quote.
    /// This creates the quote in CDK's database first, then mints.
    @objc(mintExternal:quoteId:amount:resolver:rejecter:)
    func mintExternal(_ mintUrl: String, quoteId: String, amount: NSNumber,
                      resolve: @escaping RCTPromiseResolveBlock,
                      reject: @escaping RCTPromiseRejectBlock) {
        logToFile("op: mintExternal amount=\(amount)")
        guard getInitializedRepo(reject: reject) != nil else { return }

        Task {
            do {
                // Mint - quote should be in database now
                let wallet = try await getWallet(mintUrl)
                let proofs = try await wallet.mint(
                    quoteId: quoteId,
                    amountSplitTarget: .none,
                    spendingConditions: nil
                )
                let encoded = proofs.map { encodeProof($0) }
                resolve(encodeToJson(encoded))
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("MINT_EXTERNAL_ERROR", error.localizedDescription, error)
            }
        }
    }

    @objc(mint:quoteId:conditionsJson:resolver:rejecter:)
    func mint(_ mintUrl: String, quoteId: String, conditionsJson: String?,
              resolve: @escaping RCTPromiseResolveBlock,
              reject: @escaping RCTPromiseRejectBlock) {
        logToFile("op: mint")
        guard getInitializedRepo(reject: reject) != nil else { return }

        Task {
            do {
                // Parse spending conditions if provided. Conditions that
                // cannot be parsed are rejected rather than minted unlocked.
                var conditions: SpendingConditions? = nil
                if let json = conditionsJson {
                    guard let data = json.data(using: .utf8),
                          let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                        throw makeP2PKValidationError("Spending conditions are not a JSON object")
                    }
                    conditions = try parseP2PKConditions(from: parsed)
                }

                let wallet = try await getWallet(mintUrl)
                let proofs = try await wallet.mint(
                    quoteId: quoteId,
                    amountSplitTarget: .none,
                    spendingConditions: conditions
                )
                let encoded = proofs.map { encodeProof($0) }
                resolve(encodeToJson(encoded))
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("MINT_ERROR", error.localizedDescription, error)
            }
        }
    }

    // MARK: - Melt Quotes (Paying)

    @objc(createMeltQuote:request:optionsJson:resolver:rejecter:)
    func createMeltQuote(_ mintUrl: String, request: String, optionsJson: String?,
                         resolve: @escaping RCTPromiseResolveBlock,
                         reject: @escaping RCTPromiseRejectBlock) {
        logToFile("op: createMeltQuote")
        guard getInitializedRepo(reject: reject) != nil else { return }

        Task {
            do {
                let options = parseMeltOptions(from: optionsJson)
                let wallet = try await getWallet(mintUrl)
                let quote = try await wallet.meltQuote(
                    method: .bolt11,
                    request: request,
                    options: options,
                    extra: nil
                )
                resolve(encodeToJson(encodeMeltQuote(quote)))
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("MELT_QUOTE_ERROR", error.localizedDescription, error)
            }
        }
    }

    @objc(checkMeltQuote:quoteId:resolver:rejecter:)
    func checkMeltQuote(_ mintUrl: String, quoteId: String,
                        resolve: @escaping RCTPromiseResolveBlock,
                        reject: @escaping RCTPromiseRejectBlock) {
        guard getInitializedRepo(reject: reject) != nil else { return }

        Task {
            do {
                let wallet = try await getWallet(mintUrl)
                let quote = try await wallet.checkMeltQuoteStatus(quoteId: quoteId)
                resolve(encodeToJson(encodeMeltQuote(quote)))
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("CHECK_MELT_QUOTE_ERROR", error.localizedDescription, error)
            }
        }
    }

    @objc(melt:quoteId:resolver:rejecter:)
    func melt(_ mintUrl: String, quoteId: String,
              resolve: @escaping RCTPromiseResolveBlock,
              reject: @escaping RCTPromiseRejectBlock) {
        logToFile("op: melt")
        guard getInitializedRepo(reject: reject) != nil else { return }

        Task {
            do {
                let wallet = try await getWallet(mintUrl)
                let prepared = try await wallet.prepareMelt(quoteId: quoteId)
                let melted = try await prepared.confirm()
                resolve(encodeToJson(encodeMelted(melted)))
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("MELT_ERROR", error.localizedDescription, error)
            }
        }
    }

    @objc(meltPartial:bolt11:mppAmountMsat:resolver:rejecter:)
    func meltPartial(_ mintUrl: String, bolt11: String, mppAmountMsat: NSNumber,
                     resolve: @escaping RCTPromiseResolveBlock,
                     reject: @escaping RCTPromiseRejectBlock) {
        logToFile("op: meltPartial mppAmountMsat=\(mppAmountMsat)")
        guard getInitializedRepo(reject: reject) != nil else { return }

        Task {
            do {
                let mppAmount = Amount(value: mppAmountMsat.uint64Value)
                let wallet = try await getWallet(mintUrl)

                // Step 1: Create melt quote via CDK with MPP options
                let options = MeltOptions.mpp(amount: mppAmount)
                let quote = try await wallet.meltQuote(
                    method: .bolt11,
                    request: bolt11,
                    options: options,
                    extra: nil
                )

                // Step 2: Two-phase melt. As in melt(), CDK selects proofs for
                // the quoted partial amount plus fee reserve; every proof
                // handed in stays pending while the payment is in flight
                let prepared = try await wallet.prepareMelt(quoteId: quote.id)
                let melted = try await prepared.confirm()

                // Return the id, fee reserve and expiry of the quote this
                // part was paid with so the caller can record that quote.
                var result = encodeMelted(melted)
                result["quote_id"] = quote.id
                result["fee_reserve"] = quote.feeReserve.value
                result["expiry"] = quote.expiry

                resolve(encodeToJson(result))
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("MELT_PARTIAL_ERROR", error.localizedDescription, error)
            }
        }
    }

    // MARK: - Token Operations

    @objc(prepareSend:amount:optionsJson:resolver:rejecter:)
    func prepareSend(_ mintUrl: String, amount: NSNumber, optionsJson: String?,
                     resolve: @escaping RCTPromiseResolveBlock,
                     reject: @escaping RCTPromiseRejectBlock) {
        logToFile("op: prepareSend amount=\(amount)")
        guard getInitializedRepo(reject: reject) != nil else { return }

        Task {
            do {
                let amt = Amount(value: amount.uint64Value)

                // Parse options if provided
                var includeFee = false
                var spendingConditions: SpendingConditions? = nil
                var sendKind: SendKind = .onlineExact
                if let json = optionsJson,
                   let data = json.data(using: .utf8),
                   let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                    if let fee = parsed["include_fee"] as? Bool {
                        includeFee = fee
                    }
                    // A present value that is not an object is rejected,
                    // not dropped.
                    if let cond = parsed["conditions"], !(cond is NSNull) {
                        guard let condDict = cond as? [String: Any] else {
                            throw makeP2PKValidationError("Spending conditions are not a JSON object")
                        }
                        spendingConditions = try parseP2PKConditions(from: condDict)
                    }
                    if let kindStr = parsed["send_kind"] as? String {
                        let tolerance = (parsed["tolerance"] as? NSNumber).map { Amount(value: $0.uint64Value) } ?? Amount(value: 0)
                        switch kindStr {
                        case "OfflineExact":
                            sendKind = .offlineExact
                        case "OnlineTolerance":
                            sendKind = .onlineTolerance(tolerance: tolerance)
                        case "OfflineTolerance":
                            sendKind = .offlineTolerance(tolerance: tolerance)
                        default:
                            sendKind = .onlineExact
                        }
                    }
                }

                let sendOptions = SendOptions(
                    memo: nil,
                    conditions: spendingConditions,
                    amountSplitTarget: .none,
                    sendKind: sendKind,
                    includeFee: includeFee,
                    useP2bk: false,
                    maxProofs: nil,
                    metadata: [:],
                    p2pkSigningKeys: [],
                    p2pkLockedProofSendMode: .swap
                )

                let wallet = try await getWallet(mintUrl)
                let prepared = try await wallet.prepareSend(amount: amt, options: sendOptions)
                let preparedId = prepared.operationId()
                let preparedAmount = prepared.amount().value
                let preparedFee = prepared.fee().value

                walletQueue.sync {
                    self.preparedSends[preparedId] = prepared
                }

                let result: [String: Any] = [
                    "id": preparedId,
                    "amount": preparedAmount,
                    "fee": preparedFee
                ]
                let jsonData = try JSONSerialization.data(withJSONObject: result)
                resolve(String(data: jsonData, encoding: .utf8)!)
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("PREPARE_SEND_ERROR", error.localizedDescription, error)
            }
        }
    }

    @objc(confirmSend:memo:resolver:rejecter:)
    func confirmSend(_ preparedSendId: String, memo: String?,
                     resolve: @escaping RCTPromiseResolveBlock,
                     reject: @escaping RCTPromiseRejectBlock) {
        logToFile("op: confirmSend id=\(preparedSendId)")
        let prepared: PreparedSend? = walletQueue.sync { preparedSends[preparedSendId] }
        guard let prepared else {
            reject("NO_PREPARED_SEND", "Prepared send not found", nil)
            return
        }

        Task {
            defer {
                // Always clean up prepared send, whether success or failure
                _ = walletQueue.sync {
                    self.preparedSends.removeValue(forKey: preparedSendId)
                }
            }

            do {
                let token = try await prepared.confirm(memo: memo)
                let encoded = try await encodeToken(token)
                resolve(encodeToJson(encoded))
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("CONFIRM_SEND_ERROR", error.localizedDescription, error)
            }
        }
    }

    @objc(receive:optionsJson:resolver:rejecter:)
    func receive(_ encodedToken: String, optionsJson: String?,
                 resolve: @escaping RCTPromiseResolveBlock,
                 reject: @escaping RCTPromiseRejectBlock) {
        logToFile("op: receive")
        guard getInitializedRepo(reject: reject) != nil else { return }

        Task {
            do {
                let token = try Token.fromString(encodedToken: encodedToken)

                // Parse options if provided
                var p2pkSigningKeys: [SecretKey] = []
                var preimages: [String] = []

                if let json = optionsJson,
                   let data = json.data(using: .utf8),
                   let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                    if let keys = parsed["p2pk_signing_keys"] as? [String] {
                        p2pkSigningKeys = keys.map {
                            SecretKey(hex: $0)
                        }
                    }
                    if let imgs = parsed["preimages"] as? [String] {
                        preimages = imgs
                    }
                }

                let receiveOptions = ReceiveOptions(
                    amountSplitTarget: .none,
                    p2pkSigningKeys: p2pkSigningKeys,
                    preimages: preimages,
                    metadata: [:]
                )

                // The token's mint is added on demand, matching the 0.14.x
                // MultiMintWallet behavior of allowUntrusted: true
                let tokenMintUrl = try token.mintUrl()
                let wallet = try await getWallet(tokenMintUrl.url)
                let amount = try await wallet.receive(token: token, options: receiveOptions)
                resolve(NSNumber(value: amount.value))
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("RECEIVE_ERROR", error.localizedDescription, error)
            }
        }
    }

    // MARK: - Token Utility

    @objc(decodeToken:resolver:rejecter:)
    func decodeToken(_ encodedToken: String,
                     resolve: @escaping RCTPromiseResolveBlock,
                     reject: @escaping RCTPromiseRejectBlock) {
    Task {
        do {
            let token = try Token.fromString(encodedToken: encodedToken)
            let encoded = try await encodeToken(token)
            resolve(encodeToJson(encoded))
        } catch let error as FfiError {
            let (code, message) = mapFfiError(error)
            reject(code, message, error)
        } catch {
            reject("DECODE_ERROR", error.localizedDescription, error)
        }
     }
    }

    @objc(isValidToken:resolver:rejecter:)
    func isValidToken(_ encodedToken: String,
                      resolve: @escaping RCTPromiseResolveBlock,
                      reject: @escaping RCTPromiseRejectBlock) {
        do {
            let _ = try Token.fromString(encodedToken: encodedToken)
            resolve(true)
        } catch {
            resolve(false)
        }
    }

    // MARK: - Payment Requests (NUT-18 creqA, NUT-26 creqb)

    @objc(decodePaymentRequest:resolver:rejecter:)
    func decodePaymentRequest(_ encoded: String,
                              resolve: @escaping RCTPromiseResolveBlock,
                              reject: @escaping RCTPromiseRejectBlock) {
        do {
            let request = try CashuDevKit.decodePaymentRequest(encoded: encoded)
            var result: [String: Any] = [
                "mints": request.mints(),
                "transports": request.transports().map { transport -> [String: Any] in
                    let type: String
                    switch transport.transportType {
                    case .nostr:
                        type = "nostr"
                    case .httpPost:
                        type = "post"
                    }
                    return [
                        "type": type,
                        "target": transport.target,
                        "tags": transport.tags
                    ]
                }
            ]
            if let paymentId = request.paymentId() { result["payment_id"] = paymentId }
            if let amount = request.amount() { result["amount"] = amount.value }
            if let unit = request.unit() { result["unit"] = currencyUnitToString(unit) }
            if let singleUse = request.singleUse() { result["single_use"] = singleUse }
            if let description = request.description() { result["description"] = description }
            resolve(encodeToJson(result))
        } catch let error as FfiError {
            let (code, message) = mapFfiError(error)
            reject(code, message, error)
        } catch {
            reject("DECODE_ERROR", error.localizedDescription, error)
        }
    }

    // MARK: - Restore

    @objc(restore:resolver:rejecter:)
    func restore(_ mintUrl: String,
                 resolve: @escaping RCTPromiseResolveBlock,
                 reject: @escaping RCTPromiseRejectBlock) {
        logToFile("op: restore")
        guard getInitializedRepo(reject: reject) != nil else { return }

        Task {
            do {
                let wallet = try await getWallet(mintUrl)
                // Restored splits the result into spent/unspent/pending;
                // the bridge contract is the recovered spendable amount
                let restored = try await wallet.restore()
                resolve(NSNumber(value: restored.unspent.value))
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("RESTORE_ERROR", error.localizedDescription, error)
            }
        }
    }

    @objc(restoreFromSeed:seedHex:resolver:rejecter:)
    func restoreFromSeed(_ mintUrl: String, seedHex: String,
                         resolve: @escaping RCTPromiseResolveBlock,
                         reject: @escaping RCTPromiseRejectBlock) {
        logToFile("op: restoreFromSeed")
        guard getInitializedRepo(reject: reject) != nil else { return }

        Task {
            do {
                // Step 1: Call standalone restore crate to get v1 proofs as a cashu token
                let tokenString = try ZeusCashuRestore.restoreFromSeed(mintUrl: mintUrl, seedHex: seedHex)

                // If no proofs found, return 0
                if tokenString.isEmpty {
                    resolve(NSNumber(value: 0))
                    return
                }

                // Step 2: Feed the token into CDK's receive to import proofs into the wallet
                let token = try Token.fromString(encodedToken: tokenString)

                let receiveOptions = ReceiveOptions(
                    amountSplitTarget: .none,
                    p2pkSigningKeys: [],
                    preimages: [],
                    metadata: [:]
                )

                let wallet = try await getWallet(mintUrl)
                let amount = try await wallet.receive(token: token, options: receiveOptions)
                resolve(NSNumber(value: amount.value))
            } catch let error as ZeusCashuRestore.RestoreError {
                reject("RESTORE_FROM_SEED_ERROR", "\(error)", nil)
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("RESTORE_FROM_SEED_ERROR", error.localizedDescription, error)
            }
        }
    }

    @objc(recoverIncompleteSagas:resolver:rejecter:)
    func recoverIncompleteSagas(_ mintUrl: String,
                                resolve: @escaping RCTPromiseResolveBlock,
                                reject: @escaping RCTPromiseRejectBlock) {
        guard getInitializedRepo(reject: reject) != nil else { return }

        Task {
            do {
                let wallet = try await getWallet(mintUrl)
                let report = try await wallet.recoverIncompleteSagas()
                resolve(encodeToJson([
                    "recovered": NSNumber(value: report.recovered),
                    "compensated": NSNumber(value: report.compensated),
                    "skipped": NSNumber(value: report.skipped),
                    "failed": NSNumber(value: report.failed)
                ]))
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("RECOVER_SAGAS_ERROR", error.localizedDescription, error)
            }
        }
    }

    // MARK: - Proof Management

    @objc(checkProofsState:proofsJson:resolver:rejecter:)
    func checkProofsState(_ mintUrl: String, proofsJson: String,
                          resolve: @escaping RCTPromiseResolveBlock,
                          reject: @escaping RCTPromiseRejectBlock) {
        guard getInitializedRepo(reject: reject) != nil else { return }

        Task {
            do {
                // Parse proofs from JSON
                guard let data = proofsJson.data(using: .utf8),
                      let proofsArray = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
                    reject("INVALID_PROOFS", "Could not parse proofs JSON", nil)
                    return
                }

                var proofs: [Proof] = []
                for proofDict in proofsArray {
                    guard let amount = proofDict["amount"] as? UInt64,
                          let secret = proofDict["secret"] as? String,
                          let c = proofDict["c"] as? String,
                          let keysetId = proofDict["keyset_id"] as? String else {
                        continue
                    }

                    let proof = Proof(
                        amount: Amount(value: amount),
                        secret: secret,
                        c: c,
                        keysetId: keysetId,
                        witness: nil,
                        dleq: nil,
                        p2pkE: nil
                    )
                    proofs.append(proof)
                }

                let wallet = try await getWallet(mintUrl)
                let spentFlags = try await wallet.checkProofsSpent(proofs: proofs)
                let encoded = spentFlags.map { spent -> [String: Any] in
                    return ["state": spent ? "Spent" : "Unspent"]
                }
                resolve(encodeToJson(encoded))
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("CHECK_PROOFS_ERROR", error.localizedDescription, error)
            }
        }
    }

    // MARK: - BOLT12 Support

    @objc(createMintBolt12Quote:amount:description:resolver:rejecter:)
    func createMintBolt12Quote(_ mintUrl: String, amount: NSNumber, description: String?,
                               resolve: @escaping RCTPromiseResolveBlock,
                               reject: @escaping RCTPromiseRejectBlock) {
        guard getInitializedRepo(reject: reject) != nil else { return }

        Task {
            do {
                let amt = Amount(value: amount.uint64Value)
                let wallet = try await getWallet(mintUrl)
                let quote = try await wallet.mintQuote(
                    paymentMethod: .bolt12,
                    amount: amt,
                    description: description,
                    extra: nil
                )
                resolve(encodeToJson(encodeMintQuote(quote)))
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("BOLT12_MINT_QUOTE_ERROR", error.localizedDescription, error)
            }
        }
    }

    @objc(createMeltBolt12Quote:request:optionsJson:resolver:rejecter:)
    func createMeltBolt12Quote(_ mintUrl: String, request: String, optionsJson: String?,
                               resolve: @escaping RCTPromiseResolveBlock,
                               reject: @escaping RCTPromiseRejectBlock) {
        guard getInitializedRepo(reject: reject) != nil else { return }

        Task {
            do {
                let options = parseMeltOptions(from: optionsJson)
                let wallet = try await getWallet(mintUrl)
                let quote = try await wallet.meltQuote(
                    method: .bolt12,
                    request: request,
                    options: options,
                    extra: nil
                )
                resolve(encodeToJson(encodeMeltQuote(quote)))
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("BOLT12_MELT_QUOTE_ERROR", error.localizedDescription, error)
            }
        }
    }

    @objc(createMeltHumanReadableQuote:address:amountMsat:resolver:rejecter:)
    func createMeltHumanReadableQuote(_ mintUrl: String, address: String, amountMsat: NSNumber,
                                       resolve: @escaping RCTPromiseResolveBlock,
                                       reject: @escaping RCTPromiseRejectBlock) {
        guard getInitializedRepo(reject: reject) != nil else { return }

        Task {
            do {
                let wallet = try await getWallet(mintUrl)
                let quote = try await wallet.meltHumanReadableQuote(
                    address: address,
                    amountMsat: Amount(value: amountMsat.uint64Value),
                    network: .bitcoin
                )
                resolve(encodeToJson(encodeMeltQuote(quote)))
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("HUMAN_READABLE_QUOTE_ERROR", error.localizedDescription, error)
            }
        }
    }

    // MARK: - Transactions

    @objc(listTransactions:resolver:rejecter:)
    func listTransactions(_ direction: String?,
                          resolve: @escaping RCTPromiseResolveBlock,
                          reject: @escaping RCTPromiseRejectBlock) {
        let dbHandle: WalletDatabase? = walletQueue.sync {
            guard isInitialized else { return nil }
            return self.db
        }
        guard let db = dbHandle else {
            reject("NO_WALLET", "Wallet not initialized", nil)
            return
        }

        Task {
            do {
                var txDirection: TransactionDirection? = nil
                if direction == "incoming" {
                    txDirection = .incoming
                } else if direction == "outgoing" {
                    txDirection = .outgoing
                }

                let transactions = try await db.listTransactions(
                    mintUrl: nil,
                    direction: txDirection,
                    unit: nil
                )

                let encoded = transactions.map { tx -> [String: Any] in
                    var result: [String: Any] = [
                        "id": tx.id.hex,
                        "direction": tx.direction == .incoming ? "incoming" : "outgoing",
                        "amount": tx.amount.value,
                        "mint_url": tx.mintUrl.url,
                        "timestamp": tx.timestamp,
                        "fee": tx.fee.value,
                        "state": transactionStatusToString(tx.status),
                        "unit": currencyUnitToString(tx.unit)
                    ]
                    if let memo = tx.memo {
                        result["memo"] = memo
                    }
                    if let quoteId = tx.quoteId {
                        result["quote_id"] = quoteId
                    }
                    if let paymentRequest = tx.paymentRequest {
                        result["payment_request"] = paymentRequest
                    }
                    if let paymentProof = tx.paymentProof {
                        result["payment_proof"] = paymentProof
                    }
                    if let paymentMethod = tx.paymentMethod {
                        switch paymentMethod {
                        case .bolt11:
                            result["payment_method"] = "bolt11"
                        case .bolt12:
                            result["payment_method"] = "bolt12"
                        case .onchain:
                            result["payment_method"] = "onchain"
                        case .custom(let method):
                            result["payment_method"] = method
                        }
                    }
                    return result
                }

                resolve(encodeToJson(encoded))
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("LIST_TRANSACTIONS_ERROR", error.localizedDescription, error)
            }
        }
    }

    // MARK: - Direct Proof Access (Offline Send)

    @objc(getUnspentProofs:resolver:rejecter:)
    func getUnspentProofs(_ mintUrl: String,
                          resolve: @escaping RCTPromiseResolveBlock,
                          reject: @escaping RCTPromiseRejectBlock) {
        let dbHandle: WalletDatabase? = walletQueue.sync { self.db }
        guard let db = dbHandle else {
            reject("NO_WALLET", "Wallet not initialized", nil)
            return
        }

        Task {
            do {
                let url = MintUrl(url: mintUrl)
                let proofInfos = try await db.getProofs(
                    mintUrl: url,
                    unit: .sat,
                    state: [.unspent],
                    spendingConditions: nil
                )

                let result = proofInfos.map { info -> [String: Any] in
                    return [
                        "amount": info.proof.amount.value,
                        "secret": info.proof.secret,
                        "c": info.proof.c,
                        "keyset_id": info.proof.keysetId,
                        "y": info.y.hex
                    ]
                }

                resolve(encodeToJson(result))
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("GET_PROOFS_ERROR", error.localizedDescription, error)
            }
        }
    }

    @objc(removeProofs:resolver:rejecter:)
    func removeProofs(_ proofsYJson: String,
                      resolve: @escaping RCTPromiseResolveBlock,
                      reject: @escaping RCTPromiseRejectBlock) {
        let dbHandle: WalletDatabase? = walletQueue.sync { self.db }
        guard let db = dbHandle else {
            reject("NO_WALLET", "Wallet not initialized", nil)
            return
        }

        Task {
            do {
                guard let data = proofsYJson.data(using: .utf8),
                      let yStrings = try? JSONSerialization.jsonObject(with: data) as? [String] else {
                    reject("INVALID_INPUT", "Could not parse Y values JSON", nil)
                    return
                }

                if yStrings.isEmpty {
                    resolve(nil)
                    return
                }

                let ys = yStrings.map { hex -> CashuDevKit.PublicKey in
                    CashuDevKit.PublicKey(hex: hex)
                }

                try await db.updateProofs(added: [], removedYs: ys)
                resolve(nil)
            } catch let error as FfiError {
                let (code, message) = mapFfiError(error)
                reject(code, message, error)
            } catch {
                reject("REMOVE_PROOFS_ERROR", error.localizedDescription, error)
            }
        }
    }

    // MARK: - Database Deletion

    /// Closes the repository/database handles and deletes the proof db (and
    /// its WAL/SHM sidecars) from disk. Used by "Delete Cashu data" so
    /// plaintext bearer proofs do not survive the user's deletion. Dropping
    /// the repository, db, and per-mint wallet references releases the
    /// underlying SQLite connection before the files are unlinked. Resolves
    /// false if no database was opened this session (nothing to delete).
    @objc(deleteWalletDatabase:rejecter:)
    func deleteWalletDatabase(_ resolve: @escaping RCTPromiseResolveBlock,
                              reject: @escaping RCTPromiseRejectBlock) {
        // Read the path in the same queue block that drops the handles:
        // read outside it, a concurrent initializeWallet could swap wallets
        // in between, disposing one wallet's handles and unlinking another's
        // files
        let path: String? = walletQueue.sync {
            let open = self.currentDbPath
            self.repo = nil
            self.db = nil
            self.wallets.removeAll()
            self.preparedSends.removeAll()
            self.isInitialized = false
            self.currentDbPath = nil
            return open
        }
        guard let dbPath = path else {
            resolve(false)
            return
        }
        let fm = FileManager.default
        for p in [dbPath, dbPath + "-wal", dbPath + "-shm"] {
            if fm.fileExists(atPath: p) {
                do {
                    try fm.removeItem(atPath: p)
                } catch {
                    print("CashuDevKit: failed to delete \(p): \(error)")
                }
            }
        }
        resolve(true)
    }

    /// Disposes the open CDK handles if, and only if, the database currently
    /// open is `dbFileName`, compared by basename because the JS side cannot
    /// reconstruct the absolute path this module resolves. The compare and
    /// the teardown happen inside one walletQueue block, so a wallet switch
    /// cannot land between the check and the act - the check-then-act gap a
    /// JS-side getDatabasePath() + deleteWalletDatabase() pair has, where a
    /// switch in the gap retargets the dispose (and its unlink) at the newly
    /// opened wallet's database. Unlinks nothing: the caller owns file
    /// deletion. ARC closes the SQLite connection as the last references
    /// drop. Resolves true if the handles were disposed, false when no
    /// database or a different wallet's is open.
    @objc(closeWalletDatabase:resolver:rejecter:)
    func closeWalletDatabase(_ dbFileName: String,
                             resolve: @escaping RCTPromiseResolveBlock,
                             reject: @escaping RCTPromiseRejectBlock) {
        let disposed: Bool = walletQueue.sync {
            guard let open = self.currentDbPath,
                  (open as NSString).lastPathComponent == dbFileName else {
                return false
            }
            self.repo = nil
            self.db = nil
            self.wallets.removeAll()
            self.preparedSends.removeAll()
            self.isInitialized = false
            self.currentDbPath = nil
            return true
        }
        resolve(disposed)
    }

    // MARK: - Diagnostics logging

    @objc(tailCashuLog:resolver:rejecter:)
    func tailCashuLog(_ numLines: NSNumber,
                      resolve: @escaping RCTPromiseResolveBlock,
                      reject: @escaping RCTPromiseRejectBlock) {
        // Run on logQueue so the read serializes against pending writes and
        // in-place trims, keeping disk I/O off the module queue.
        let lines = max(0, numLines.intValue)
        logQueue.async {
            let content = LogFileObserver.tailFile(
                path: self.getCashuLogPath(), numLines: lines)
            resolve(content)
        }
    }

    @objc(clearCashuLog:rejecter:)
    func clearCashuLog(_ resolve: @escaping RCTPromiseResolveBlock,
                       reject: @escaping RCTPromiseRejectBlock) {
        // Serialized on logQueue so any queued logToFile calls drain before
        // the file is deleted during wallet deletion or Clear All Data.
        logQueue.async {
            let path = self.getCashuLogPath()
            let fm = FileManager.default
            if fm.fileExists(atPath: path) {
                do {
                    try fm.removeItem(atPath: path)
                } catch let error as CocoaError where error.code == .fileNoSuchFile {
                    // Already removed concurrently; treat as cleared.
                } catch {
                    reject("CLEAR_LOG_ERROR", error.localizedDescription, error)
                    return
                }
            }
            self.writesSinceTrimCheck = Self.trimCheckInterval
            resolve(true)
        }
    }

    // MARK: - Cleanup

    override func invalidate() {
        walletQueue.sync {
            repo = nil
            db = nil
            wallets.removeAll()
            preparedSends.removeAll()
            isInitialized = false
        }
        super.invalidate()
    }
}
