import Foundation
import CommonCrypto
import LDKNodeFFI

@objc(LdkNodeModule)
class LdkNodeModule: RCTEventEmitter {

    private var node: Node?
    // Signaled when a dual-store build that outlived its timeout finishes
    // (including its own cleanup). A new build must not touch the same
    // storage dir until then.
    private var pendingBuildDoneSemaphore: DispatchSemaphore?
    private let nodeLock = NSLock()
    // Advanced under nodeLock by stop() and by every buildNode(). A build
    // publishes its node only while the generation is still the one it
    // started with, so a build that was waiting on VSS when the wallet was
    // stopped or switched cannot install the old wallet's node afterwards.
    private var buildGeneration: UInt64 = 0
    private var builder: Builder?
    private var logFileObserver: LogFileObserver?

    // Stored config values for building with custom Config
    private var storedNetwork: Network = .bitcoin
    private var storedStorageDirPath: String = ""
    private var storedListeningAddresses: [SocketAddress]?
    private var storedTrustedPeers0conf: [PublicKey] = []

    // Stored builder settings (not part of Config)
    private var storedEsploraServerUrl: String?
    private var storedElectrumServerUrl: String?
    private var storedP2mrWalletConfig: P2mrWalletConfig?
    private var storedPqP2pConfig: PqP2pConfig?
    private var storedRgsServerUrl: String?
    private var storedScorerUrl: String?
    private var storedLsps1NodeId: PublicKey?
    private var storedLsps1Address: SocketAddress?
    private var storedLsps1Token: String?
    private var storedLsps2NodeId: PublicKey?
    private var storedLsps2Address: SocketAddress?
    private var storedLsps2Token: String?
    private var storedLsps7NodeId: PublicKey?
    private var storedLsps7Address: SocketAddress?
    private var storedLsps7Token: String?

    // VSS (Versioned Storage Service) config
    private var storedVssUrl: String?
    private var storedVssStoreId: String?
    private var storedVssHeaders: [String: String] = [:]
    private var storedVssBuildTimeout: TimeInterval = 30
    private var storedVssFailOnError: Bool = false

    @objc
    override static func moduleName() -> String! {
        "LdkNodeModule"
    }

    override func supportedEvents() -> [String]! {
        return ["LdkNodeEvent", "ldklog"]
    }

    @objc
    override static func requiresMainQueueSetup() -> Bool {
        return false
    }

    /// Thread-safe read of the current Node reference.
    private func getNode() -> Node? {
        nodeLock.lock()
        defer { nodeLock.unlock() }
        return node
    }

    /// Thread-safe write of the Node reference.
    private func setNode(_ newNode: Node?) {
        nodeLock.lock()
        defer { nodeLock.unlock() }
        node = newNode
    }

    /// Thread-safe swap: sets node to nil and returns the old value.
    private func takeNode() -> Node? {
        nodeLock.lock()
        defer { nodeLock.unlock() }
        let old = node
        node = nil
        return old
    }

    /// Takes the node like takeNode() and, in the same critical section,
    /// invalidates any build in flight. Returns the new generation.
    private func takeNodeAndAdvanceGeneration() -> (node: Node?, generation: UInt64) {
        nodeLock.lock()
        defer { nodeLock.unlock() }
        let old = node
        node = nil
        buildGeneration &+= 1
        return (old, buildGeneration)
    }

    private func isCurrentBuild(_ generation: UInt64) -> Bool {
        nodeLock.lock()
        defer { nodeLock.unlock() }
        return generation == buildGeneration
    }

    /// Publishes a built node and consumes the builder, unless stop() or a
    /// newer buildNode() ran since the build started. When the dual-store
    /// build produced no node, buildLocal runs here, under nodeLock, so that
    /// stop() and the next buildNode() wait for it instead of opening the
    /// same storage dir while it is still running. Returns nil, without
    /// running buildLocal, for a superseded build.
    private func publishNode(_ builtNode: Node?, generation: UInt64, buildLocal: () throws -> Node) rethrows -> Node? {
        nodeLock.lock()
        defer { nodeLock.unlock() }
        guard generation == buildGeneration else { return nil }
        // buildNode() and stop() clear the node when they advance the
        // generation, so a current build should never find one here. Do not
        // replace a node that may be running without stopping it.
        guard node == nil else {
            NSLog("LdkNodeModule: buildNode: a node is already published, discarding this build")
            return nil
        }
        let newNode = try builtNode ?? buildLocal()
        node = newNode
        builder = nil // Builder is consumed
        return newNode
    }

    /// Drops a node built by a superseded build. The builder and stored
    /// config may already belong to the next wallet, so this leaves them
    /// alone.
    private func rejectSupersededBuild(_ builtNode: Node?, reject: @escaping RCTPromiseRejectBlock) {
        NSLog("LdkNodeModule: buildNode: superseded by stop() or a newer build, discarding its node")
        if let staleNode = builtNode {
            do { try staleNode.stop() } catch { /* never started */ }
            DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 2.0) {
                withExtendedLifetime(staleNode) {}
            }
        }
        reject("build_cancelled", "The node was stopped before its build finished", nil)
    }

    private func resetStoredConfig() {
        storedNetwork = .bitcoin
        storedStorageDirPath = ""
        storedListeningAddresses = nil
        storedTrustedPeers0conf = []
        storedEsploraServerUrl = nil
        storedElectrumServerUrl = nil
        storedP2mrWalletConfig = nil
        storedPqP2pConfig = nil
        storedRgsServerUrl = nil
        storedScorerUrl = nil
        storedLsps1NodeId = nil
        storedLsps1Address = nil
        storedLsps1Token = nil
        storedLsps2NodeId = nil
        storedLsps2Address = nil
        storedLsps2Token = nil
        storedLsps7NodeId = nil
        storedLsps7Address = nil
        storedLsps7Token = nil
        storedVssUrl = nil
        storedVssStoreId = nil
        storedVssHeaders = [:]
        storedVssBuildTimeout = 30
        storedVssFailOnError = false
    }

    // MARK: - Builder Methods

    @objc(createBuilder:rejecter:)
    func createBuilder(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        resetStoredConfig()
        self.builder = Builder()
        resolve(["status": "ok"])
    }

    @objc(setNetwork:resolver:rejecter:)
    func setNetwork(_ network: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let builder = self.builder else {
            reject("error", "Builder not initialized", nil)
            return
        }

        let networkEnum: Network
        switch network.lowercased() {
        case "bitcoin", "mainnet":
            networkEnum = Network.bitcoin
        case "testnet":
            networkEnum = Network.testnet
        case "signet":
            networkEnum = Network.signet
        case "regtest":
            networkEnum = Network.regtest
        default:
            reject("error", "Unknown network: \(network)", nil)
            return
        }

        self.storedNetwork = networkEnum
        builder.setNetwork(network: networkEnum)
        resolve(["status": "ok"])
    }

    @objc(setStorageDirPath:resolver:rejecter:)
    func setStorageDirPath(_ path: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let builder = self.builder else {
            reject("error", "Builder not initialized", nil)
            return
        }

        self.storedStorageDirPath = path
        builder.setStorageDirPath(storageDirPath: path)
        resolve(["status": "ok"])
    }

    @objc(setEsploraServer:resolver:rejecter:)
    func setEsploraServer(_ serverUrl: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let builder = self.builder else {
            reject("error", "Builder not initialized", nil)
            return
        }

        self.storedEsploraServerUrl = serverUrl
        self.storedElectrumServerUrl = nil
        builder.setChainSourceEsplora(serverUrl: serverUrl, config: createEsploraSyncConfig())
        resolve(["status": "ok"])
    }

    @objc(setElectrumServer:resolver:rejecter:)
    func setElectrumServer(_ serverUrl: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let builder = self.builder else {
            reject("error", "Builder not initialized", nil)
            return
        }

        self.storedElectrumServerUrl = serverUrl
        self.storedEsploraServerUrl = nil
        builder.setChainSourceElectrum(serverUrl: serverUrl, config: createElectrumSyncConfig())
        resolve(["status": "ok"])
    }

    @objc(setP2mrWallet:defaultSpendPath:shrincsTreeDepth:registerFreshShrincsState:resolver:rejecter:)
    func setP2mrWallet(_ descriptorPolicy: String, defaultSpendPath: String, shrincsTreeDepth: NSNumber, registerFreshShrincsState: Bool, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let builder = self.builder else {
            reject("error", "Builder not initialized", nil)
            return
        }

        let depth = shrincsTreeDepth.intValue
        guard depth >= 1 && depth <= 16 else {
            reject("error", "Invalid SHRINCS tree depth: \(depth)", nil)
            return
        }

        guard let policyEnum = parseP2mrDescriptorPolicy(descriptorPolicy) else {
            reject("error", "Unknown P2MR descriptor policy: \(descriptorPolicy)", nil)
            return
        }

        guard let spendPathEnum = parseP2mrSpendPath(defaultSpendPath) else {
            reject("error", "Unknown P2MR spend path: \(defaultSpendPath)", nil)
            return
        }

        let p2mrConfig = P2mrWalletConfig(
            descriptorPolicy: policyEnum,
            defaultSpendPath: spendPathEnum,
            shrincsTreeDepth: UInt8(depth),
            registerFreshShrincsState: registerFreshShrincsState
        )
        self.storedP2mrWalletConfig = p2mrConfig
        builder.setP2mrWallet(config: p2mrConfig)
        resolve(["status": "ok"])
    }

    private func parseP2mrDescriptorPolicy(_ policy: String) -> P2mrDescriptorPolicy? {
        switch policy.lowercased() {
        case "hybrid":
            return .hybrid
        case "triple_bagged", "triplebagged":
            return .tripleBagged
        case "dual_leaf", "dualleaf":
            return .dualLeaf
        case "hashstone_three_leaf", "hashstonethreeleaf":
            return .hashstoneThreeLeaf
        case "double_protection", "doubleprotection":
            return .doubleProtection
        default:
            return nil
        }
    }

    private func parseP2mrSpendPath(_ spendPath: String) -> P2mrSpendPath? {
        switch spendPath.lowercased() {
        case "hybrid":
            return .hybrid
        case "triple_bagged", "triplebagged":
            return .tripleBagged
        case "shrincs":
            return .shrincs
        case "ecc":
            return .ecc
        case "p521", "p-521":
            return .p521
        default:
            return nil
        }
    }

    @objc(setPqP2pConfig:onionMode:resolver:rejecter:)
    func setPqP2pConfig(_ transportMode: String, onionMode: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let builder = self.builder else {
            reject("error", "Builder not initialized", nil)
            return
        }

        guard let transportEnum = parsePqTransportMode(transportMode) else {
            reject("error", "Unknown PQ transport mode: \(transportMode)", nil)
            return
        }

        guard let onionEnum = parsePqOnionMode(onionMode) else {
            reject("error", "Unknown PQ onion mode: \(onionMode)", nil)
            return
        }

        let pqConfig = PqP2pConfig(transportMode: transportEnum, onionMode: onionEnum)
        self.storedPqP2pConfig = pqConfig
        builder.setPqP2pConfig(config: pqConfig)
        resolve(["status": "ok"])
    }

    private func parsePqTransportMode(_ mode: String) -> PqTransportMode? {
        switch mode.lowercased() {
        case "classical_only", "classicalonly", "classical":
            return .classicalOnly
        case "pq_preferred_with_fallback", "pqpreferredwithfallback", "pq_preferred":
            return .pqPreferredWithFallback
        case "pq_preferred_no_fallback", "pqpreferrednofallback":
            return .pqPreferredNoFallback
        case "pq_strict", "pqstrict":
            return .pqStrict
        default:
            return nil
        }
    }

    private func serializePqTransportMode(_ mode: PqTransportMode) -> String {
        switch mode {
        case .classicalOnly:
            return "classical_only"
        case .pqPreferredWithFallback:
            return "pq_preferred_with_fallback"
        case .pqPreferredNoFallback:
            return "pq_preferred_no_fallback"
        case .pqStrict:
            return "pq_strict"
        }
    }

    private func parsePqOnionMode(_ mode: String) -> PqOnionMode? {
        switch mode.lowercased() {
        case "classical_only", "classicalonly", "classical":
            return .classicalOnly
        case "pq_preferred", "pqpreferred":
            return .pqPreferred
        case "pq_strict", "pqstrict":
            return .pqStrict
        default:
            return nil
        }
    }

    private func serializePqOnionMode(_ mode: PqOnionMode) -> String {
        switch mode {
        case .classicalOnly:
            return "classical_only"
        case .pqPreferred:
            return "pq_preferred"
        case .pqStrict:
            return "pq_strict"
        }
    }

    private func serializeChannelCryptoType(_ cryptoType: ChannelCryptoType) -> String {
        switch cryptoType {
        case .p2wsh:
            return "p2wsh"
        case .p2tr:
            return "p2tr"
        case .p2mrHybrid:
            return "p2mr_hybrid"
        case .p2mrMusig2:
            return "p2mr_musig2"
        case .p2mrShrincs:
            return "p2mr_shrincs"
        case .p2mrTripleBagged:
            return "p2mr_triple_bagged"
        case .p2mrP521Shrincs:
            return "p2mr_p521_shrincs"
        case .p2mrEccP521:
            return "p2mr_ecc_p521"
        case .p2mrP521:
            return "p2mr_p521"
        case .p2mrHashstoneTree:
            return "p2mr_hashstone_tree"
        }
    }

    private func bytesToHex(_ data: Data) -> String {
        return data.map { String(format: "%02x", $0) }.joined()
    }

    private func hexToBytes(_ hex: String) -> Data? {
        let trimmed = hex.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.count % 2 == 0 else { return nil }
        var data = Data(capacity: trimmed.count / 2)
        var index = trimmed.startIndex
        while index < trimmed.endIndex {
            let nextIndex = trimmed.index(index, offsetBy: 2)
            guard let byte = UInt8(trimmed[index..<nextIndex], radix: 16) else {
                return nil
            }
            data.append(byte)
            index = nextIndex
        }
        return data
    }

    private func parseChannelCryptoType(_ cryptoType: String) -> ChannelCryptoType? {
        switch cryptoType.lowercased() {
        case "p2wsh":
            return .p2wsh
        case "p2tr":
            return .p2tr
        case "p2mr_hybrid", "p2mrhybrid":
            return .p2mrHybrid
        case "p2mr_musig2", "p2mrmusig2":
            return .p2mrMusig2
        case "p2mr_shrincs", "p2mrshrincs":
            return .p2mrShrincs
        case "p2mr_triple_bagged", "p2mrtriplebagged":
            return .p2mrTripleBagged
        case "p2mr_p521_shrincs", "p2mrp521shrincs":
            return .p2mrP521Shrincs
        case "p2mr_ecc_p521", "p2mreccp521":
            return .p2mrEccP521
        case "p2mr_p521", "p2mrp521":
            return .p2mrP521
        case "p2mr_hashstone_tree", "p2mrhashstonetree", "p2mr_hashcover_tree", "p2mrhashcovertree":
            return .p2mrHashstoneTree
        default:
            return nil
        }
    }

    private func serializePqChannelLifecyclePhase(_ phase: PqChannelLifecyclePhase) -> String {
        switch phase {
        case .awaitingAccept:
            return "awaiting_accept"
        case .awaitingFunding:
            return "awaiting_funding"
        case .awaitingReady:
            return "awaiting_ready"
        case .normal:
            return "normal"
        case .closed:
            return "closed"
        }
    }

    @objc(setGossipSourceRgs:resolver:rejecter:)
    func setGossipSourceRgs(_ rgsServerUrl: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let builder = self.builder else {
            reject("error", "Builder not initialized", nil)
            return
        }

        self.storedRgsServerUrl = rgsServerUrl
        builder.setGossipSourceRgs(rgsServerUrl: rgsServerUrl)
        resolve(["status": "ok"])
    }

    @objc(setPathfindingScoresSource:resolver:rejecter:)
    func setPathfindingScoresSource(_ url: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let builder = self.builder else {
            reject("error", "Builder not initialized", nil)
            return
        }

        self.storedScorerUrl = url
        builder.setPathfindingScoresSource(url: url)
        resolve(nil)
    }

    @objc(setTrustedPeers0conf:resolver:rejecter:)
    func setTrustedPeers0conf(_ peers: [String], resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard self.builder != nil else {
            reject("error", "Builder not initialized", nil)
            return
        }

        // PublicKey is a typealias for String, so we can use the peers directly
        self.storedTrustedPeers0conf = peers
        resolve(["status": "ok"])
    }

    @objc(setVssServer:storeId:headers:resolver:rejecter:)
    func setVssServer(_ vssUrl: String, storeId: String, headers: NSDictionary?, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard self.builder != nil else {
            reject("error", "Builder not initialized", nil)
            return
        }

        self.storedVssUrl = vssUrl
        self.storedVssStoreId = storeId
        if let headers = headers as? [String: String] {
            self.storedVssHeaders = headers
        } else {
            self.storedVssHeaders = [:]
        }
        resolve(["status": "ok"])
    }

    @objc(setVssBuildTimeout:resolver:rejecter:)
    func setVssBuildTimeout(_ timeoutSeconds: NSNumber, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        self.storedVssBuildTimeout = timeoutSeconds.doubleValue
        NSLog("%@", "LdkNodeModule: VSS build timeout set to \(self.storedVssBuildTimeout)s")
        resolve(["status": "ok"])
    }

    @objc(setVssFailOnError:resolver:rejecter:)
    func setVssFailOnError(_ enabled: NSNumber, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        self.storedVssFailOnError = enabled.boolValue
        NSLog("%@", "LdkNodeModule: VSS fail-on-error set to \(self.storedVssFailOnError)")
        resolve(["status": "ok"])
    }

    @objc(setGossipSourceP2p:rejecter:)
    func setGossipSourceP2p(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let builder = self.builder else {
            reject("error", "Builder not initialized", nil)
            return
        }

        builder.setGossipSourceP2p()
        resolve(["status": "ok"])
    }

    @objc(setListeningAddresses:resolver:rejecter:)
    func setListeningAddresses(_ addresses: [String], resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let builder = self.builder else {
            reject("error", "Builder not initialized", nil)
            return
        }

        do {
            // SocketAddress is a String typealias, so we pass addresses directly
            self.storedListeningAddresses = addresses
            try builder.setListeningAddresses(listeningAddresses: addresses)
            resolve(["status": "ok"])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(setLiquiditySourceLsps1:address:token:resolver:rejecter:)
    func setLiquiditySourceLsps1(_ nodeId: String, address: String, token: String?, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let builder = self.builder else {
            reject("error", "Builder not initialized", nil)
            return
        }

        // PublicKey and SocketAddress are String typealiases
        self.storedLsps1NodeId = nodeId
        self.storedLsps1Address = address
        self.storedLsps1Token = token
        builder.setLiquiditySourceLsps1(nodeId: nodeId, address: address, token: token)
        resolve(["status": "ok"])
    }

    @objc(setLiquiditySourceLsps2:address:token:resolver:rejecter:)
    func setLiquiditySourceLsps2(_ nodeId: String, address: String, token: String?, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let builder = self.builder else {
            reject("error", "Builder not initialized", nil)
            return
        }

        // PublicKey and SocketAddress are String typealiases
        self.storedLsps2NodeId = nodeId
        self.storedLsps2Address = address
        self.storedLsps2Token = token
        builder.setLiquiditySourceLsps2(nodeId: nodeId, address: address, token: token)
        resolve(["status": "ok"])
    }

    @objc(setLiquiditySourceLsps7:address:token:resolver:rejecter:)
    func setLiquiditySourceLsps7(_ nodeId: String, address: String, token: String?, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard self.builder != nil else {
            reject("error", "Builder not initialized", nil)
            return
        }

        self.storedLsps7NodeId = nodeId
        self.storedLsps7Address = address
        self.storedLsps7Token = token
        resolve(["status": "ok"])
    }

    // MARK: - Crypto Methods

    /// Native PBKDF2-SHA512 for BIP39 seed derivation.
    /// JS PBKDF2 takes ~3.4s; native CommonCrypto does it in ~5ms.
    @objc(mnemonicToSeed:passphrase:resolver:rejecter:)
    func mnemonicToSeed(_ mnemonic: String, passphrase: String?, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        DispatchQueue.global(qos: .userInitiated).async {
            let password = mnemonic.decomposedStringWithCompatibilityMapping
            let salt = ("mnemonic" + (passphrase ?? "")).decomposedStringWithCompatibilityMapping

            guard let passwordData = password.data(using: .utf8),
                  let saltData = salt.data(using: .utf8) else {
                reject("error", "Failed to encode mnemonic/passphrase", nil)
                return
            }

            var seed = [UInt8](repeating: 0, count: 64)
            let status = CCKeyDerivationPBKDF(
                CCPBKDFAlgorithm(kCCPBKDF2),
                password, passwordData.count,
                salt, saltData.count,
                CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA512),
                2048,
                &seed, 64
            )

            guard status == kCCSuccess else {
                reject("error", "PBKDF2 failed with status \(status)", nil)
                return
            }

            let hexSeed = seed.map { String(format: "%02x", $0) }.joined()
            resolve(hexSeed)
        }
    }

    // MARK: - Mnemonic Methods

    @objc(generateMnemonic:resolver:rejecter:)
    func generateMnemonic(_ wordCount: NSNumber, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        let wc: WordCount
        switch wordCount.intValue {
        case 12:
            wc = WordCount.words12
        case 18:
            wc = WordCount.words18
        case 24:
            wc = WordCount.words24
        default:
            wc = WordCount.words12
        }

        let mnemonic = generateEntropyMnemonic(wordCount: wc)
        resolve(["mnemonic": mnemonic])
    }

    // MARK: - Node Build Methods

    @objc(buildNode:passphrase:resolver:rejecter:)
    func buildNode(_ mnemonic: String, passphrase: String?, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard self.builder != nil else {
            reject("error", "Builder not initialized", nil)
            return
        }

        // Stop and release any existing node before building a new one.
        // Call stop() on this (non-Tokio) thread, then keep the reference
        // alive briefly so internal Tokio tasks can drop their Arc refs
        // before ours — preventing the Runtime-dropped-on-worker panic.
        let (existing, generation) = self.takeNodeAndAdvanceGeneration()
        if let existingNode = existing {
            self.logFileObserver?.stopObserving()
            self.logFileObserver = nil
            do { try existingNode.stop() } catch { /* already released */ }
            DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 2.0) {
                withExtendedLifetime(existingNode) {}
            }
        }

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else {
                reject("error", "Module deallocated", nil)
                return
            }

            // A previous dual-store build may still be blocked in the FFI
            // after its timeout was rejected. It stops its node and removes
            // the storage dir when it finishes — starting another build over
            // the same path before then would race that cleanup.
            if let pendingDone = self.pendingBuildDoneSemaphore {
                NSLog("LdkNodeModule: buildNode: waiting up to 10s for a previous dual-store build to finish")
                if pendingDone.wait(timeout: .now() + 10) == .timedOut {
                    reject("build_in_progress", "A previous node build is still waiting on the VSS server. Please wait a moment and try again.", nil)
                    return
                }
                self.pendingBuildDoneSemaphore = nil
            }

            do {
                // Always create a Config with anchor channels enabled to ensure proper channel type negotiation
                // Create AnchorChannelsConfig (required for LSP zero-conf anchor channels)
                let anchorConfig = AnchorChannelsConfig(
                    trustedPeersNoReserve: self.storedTrustedPeers0conf,
                    perChannelReserveSats: 25000
                )

                // Create a Config with anchorChannelsConfig always set
                let config = Config(
                    storageDirPath: self.storedStorageDirPath,
                    network: self.storedNetwork,
                    listeningAddresses: self.storedListeningAddresses,
                    announcementAddresses: nil,
                    nodeAlias: nil,
                    trustedPeers0conf: self.storedTrustedPeers0conf,
                    probingLiquidityLimitMultiplier: 3,
                    anchorChannelsConfig: anchorConfig,
                    routeParameters: nil
                )

                let nodeEntropy = NodeEntropy.fromBip39Mnemonic(mnemonic: mnemonic, passphrase: passphrase)
                // Read before the VSS wait: by the time it returns, a stop and
                // the next wallet's setup may have replaced the stored values
                let failHard = self.storedVssFailOnError
                let storageDirPath = self.storedStorageDirPath
                var builtNode: Node? = nil
                var vssError: String? = nil
                var vssBuildPending = false

                if let vssUrl = self.storedVssUrl, let vssStoreId = self.storedVssStoreId {
                    NSLog("%@", "LdkNodeModule: Building node with dual store (VSS + local): \(vssUrl)")

                    let semaphore = DispatchSemaphore(value: 0)
                    let doneSemaphore = DispatchSemaphore(value: 0)
                    var buildResult: Node?
                    var buildError: Error?
                    // Whoever claims the result first owns it: the build closure
                    // on completion (caller uses it), or the caller on timeout
                    // (the build is orphaned and must clean up after itself).
                    let claimLock = NSLock()
                    var resultClaimed = false
                    let claimResult: () -> Bool = {
                        claimLock.lock()
                        defer { claimLock.unlock() }
                        if resultClaimed { return false }
                        resultClaimed = true
                        return true
                    }
                    let dualStoreStart = CFAbsoluteTimeGetCurrent()

                    let workItem = DispatchWorkItem {
                        let ffiStart = CFAbsoluteTimeGetCurrent()
                        NSLog("LdkNodeModule: [timing] FFI buildWithDualStore starting")
                        do {
                            let dualBuilder = Builder.fromConfig(config: config)
                            self.applyBuilderSettings(dualBuilder)
                            buildResult = try dualBuilder.buildWithDualStoreAndFixedHeaders(nodeEntropy: nodeEntropy, vssUrl: vssUrl, storeId: vssStoreId, fixedHeaders: self.storedVssHeaders)
                            let ffiMs = Int((CFAbsoluteTimeGetCurrent() - ffiStart) * 1000)
                            NSLog("%@", "LdkNodeModule: [timing] FFI buildWithDualStore completed in \(ffiMs)ms")
                        } catch {
                            let ffiMs = Int((CFAbsoluteTimeGetCurrent() - ffiStart) * 1000)
                            NSLog("%@", "LdkNodeModule: [timing] FFI buildWithDualStore failed in \(ffiMs)ms: \(error)")
                            buildError = error
                        }
                        semaphore.signal()

                        // If the caller claimed a timeout it has already rejected
                        // and moved on — this build is orphaned. Stop the node,
                        // and on the hard-fail (restore) path remove the storage
                        // dir it may have partially written so a retry starts
                        // clean. This runs here because only this closure knows
                        // when the blocking FFI call has actually finished.
                        if !claimResult() {
                            let totalMs = Int((CFAbsoluteTimeGetCurrent() - dualStoreStart) * 1000)
                            NSLog("%@", "LdkNodeModule: [timing] Cleaning up orphaned dual-store build after timeout (FFI actually finished in \(totalMs)ms)")
                            if let orphan = buildResult {
                                do { try orphan.stop() } catch {}
                            }
                            if failHard {
                                try? FileManager.default.removeItem(atPath: storageDirPath)
                            }
                        }
                        doneSemaphore.signal()
                    }

                    DispatchQueue.global(qos: .userInitiated).async(execute: workItem)
                    var completed = semaphore.wait(timeout: .now() + self.storedVssBuildTimeout) != .timedOut

                    if !completed && !claimResult() {
                        // The FFI finished in the instant between the wait timing
                        // out and our claim — the closure won't clean up, so take
                        // the result after all.
                        completed = true
                    }

                    if !completed {
                        vssBuildPending = true
                        self.pendingBuildDoneSemaphore = doneSemaphore
                        let elapsedMs = Int((CFAbsoluteTimeGetCurrent() - dualStoreStart) * 1000)
                        vssError = "VSS server at \(vssUrl) did not respond within \(Int(self.storedVssBuildTimeout))s"
                        NSLog("%@", "LdkNodeModule: [timing] Dual store timed out at \(elapsedMs)ms — \(vssError!)")
                    } else if let error = buildError {
                        let elapsedMs = Int((CFAbsoluteTimeGetCurrent() - dualStoreStart) * 1000)
                        vssError = "Dual store setup failed: \(self.errorMessage(error))"
                        NSLog("%@", "LdkNodeModule: [timing] Dual store failed at \(elapsedMs)ms — \(vssError!)")
                    } else {
                        let elapsedMs = Int((CFAbsoluteTimeGetCurrent() - dualStoreStart) * 1000)
                        builtNode = buildResult
                        NSLog("%@", "LdkNodeModule: [timing] Node built with dual store successfully in \(elapsedMs)ms")
                    }
                }

                // During restore-from-seed a silent local fallback would come up
                // as a fresh node with no channels — fail hard instead so the
                // caller can surface the error and retry
                if let vssError = vssError, failHard {
                    if self.isCurrentBuild(generation) {
                        self.builder = nil
                    }
                    // A failed build can leave a partial local DB that would
                    // shadow VSS on retry. On a fast failure remove it now; on
                    // timeout the still-running build closure removes it once
                    // the FFI call returns.
                    if !vssBuildPending {
                        try? FileManager.default.removeItem(atPath: storageDirPath)
                    }
                    reject("vss_error", vssError, nil)
                    return
                }

                let published = try self.publishNode(builtNode, generation: generation) {
                    // Fall back to local SQLite store if dual store failed or VSS was not configured
                    if vssError != nil {
                        NSLog("LdkNodeModule: [timing] Falling back to local SQLite store")
                    }
                    let localStart = CFAbsoluteTimeGetCurrent()
                    let localBuilder = Builder.fromConfig(config: config)
                    self.applyBuilderSettings(localBuilder)
                    let localNode = try localBuilder.build(nodeEntropy: nodeEntropy)
                    let localMs = Int((CFAbsoluteTimeGetCurrent() - localStart) * 1000)
                    NSLog("%@", "LdkNodeModule: [timing] Local-only build completed in \(localMs)ms")
                    return localNode
                }
                guard published != nil else {
                    self.rejectSupersededBuild(builtNode, reject: reject)
                    return
                }
                var result: [String: Any] = [:]
                if let vssError = vssError {
                    result["vssError"] = vssError
                }
                resolve(result)
            } catch {
                reject("error", self.errorMessage(error), error)
            }
        }
    }

    private func applyBuilderSettings(_ builder: Builder) {
        if let electrumUrl = self.storedElectrumServerUrl {
            NSLog("%@", "LdkNodeModule: applyBuilderSettings: Electrum server = \(electrumUrl)")
            builder.setChainSourceElectrum(serverUrl: electrumUrl, config: createElectrumSyncConfig())
        } else if let esploraUrl = self.storedEsploraServerUrl {
            NSLog("%@", "LdkNodeModule: applyBuilderSettings: Esplora server = \(esploraUrl)")
            builder.setChainSourceEsplora(serverUrl: esploraUrl, config: createEsploraSyncConfig())
        }
        if let p2mrConfig = self.storedP2mrWalletConfig {
            NSLog("%@", "LdkNodeModule: applyBuilderSettings: P2MR wallet enabled (depth=\(p2mrConfig.shrincsTreeDepth), registerFresh=\(p2mrConfig.registerFreshShrincsState))")
            builder.setP2mrWallet(config: p2mrConfig)
        }
        if let pqP2pConfig = self.storedPqP2pConfig {
            NSLog("%@", "LdkNodeModule: applyBuilderSettings: PQ P2P config enabled (transport=\(pqP2pConfig.transportMode), onion=\(pqP2pConfig.onionMode))")
            builder.setPqP2pConfig(config: pqP2pConfig)
        }
        if let rgsUrl = self.storedRgsServerUrl {
            NSLog("%@", "LdkNodeModule: applyBuilderSettings: RGS server = \(rgsUrl)")
            builder.setGossipSourceRgs(rgsServerUrl: rgsUrl)
        }
        if let scorerUrl = self.storedScorerUrl {
            NSLog("%@", "LdkNodeModule: applyBuilderSettings: Scorer URL = \(scorerUrl)")
            builder.setPathfindingScoresSource(url: scorerUrl)
        }
        if let lsps1NodeId = self.storedLsps1NodeId, let lsps1Address = self.storedLsps1Address {
            builder.setLiquiditySourceLsps1(nodeId: lsps1NodeId, address: lsps1Address, token: self.storedLsps1Token)
        }
        if let lsps2NodeId = self.storedLsps2NodeId, let lsps2Address = self.storedLsps2Address {
            builder.setLiquiditySourceLsps2(nodeId: lsps2NodeId, address: lsps2Address, token: self.storedLsps2Token)
        }
        if let lsps7NodeId = self.storedLsps7NodeId, let lsps7Address = self.storedLsps7Address {
            builder.setLiquiditySourceLsps7(nodeId: lsps7NodeId, address: lsps7Address, token: self.storedLsps7Token)
        }

        if !self.storedStorageDirPath.isEmpty {
            NSLog("LdkNodeModule: applyBuilderSettings: Enabling filesystem logger")
            builder.setFilesystemLogger(logFilePath: "\(self.storedStorageDirPath)/ldk_node.log", maxLogLevel: .info)
        }
    }

    private func createEsploraSyncConfig() -> EsploraSyncConfig {
        return EsploraSyncConfig(
            backgroundSyncConfig: BackgroundSyncConfig(
                onchainWalletSyncIntervalSecs: 60,
                lightningWalletSyncIntervalSecs: 60,
                feeRateCacheUpdateIntervalSecs: 600
            )
        )
    }

    private func createElectrumSyncConfig() -> ElectrumSyncConfig {
        return ElectrumSyncConfig(
            backgroundSyncConfig: BackgroundSyncConfig(
                onchainWalletSyncIntervalSecs: 60,
                lightningWalletSyncIntervalSecs: 60,
                feeRateCacheUpdateIntervalSecs: 600
            )
        )
    }

    // MARK: - Node Lifecycle Methods

    @objc(start:rejecter:)
    func start(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        do {
            try node.start()
            resolve(["status": "ok"])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(stop:rejecter:)
    func stop(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        // Also cancels a build still in flight (see buildGeneration)
        guard let node = self.takeNodeAndAdvanceGeneration().node else {
            // No node to stop - that's OK
            resolve(["status": "ok"])
            return
        }

        self.logFileObserver?.stopObserving()
        self.logFileObserver = nil

        // Stop the node on a non-Tokio GCD thread and resolve after it
        // completes. This ensures callers can safely delete wallet files
        // or start a new node after stop() resolves.
        // Keep the reference alive briefly after stop() so that internal
        // Tokio tasks can drop their Arc refs before ours — preventing the
        // Runtime-dropped-on-worker panic.
        DispatchQueue.global(qos: .userInitiated).async {
            do { try node.stop() } catch { /* Node may not have been started */ }
            DispatchQueue.main.async {
                resolve(["status": "ok"])
            }
            // Hold the reference for 2 seconds to let Tokio tasks finish cleanup
            DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 2.0) {
                withExtendedLifetime(node) {}
            }
        }
    }

    @objc(syncWallets:rejecter:)
    func syncWallets(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        DispatchQueue.global(qos: .userInitiated).async {
            do {
                try node.syncWallets()
                resolve(["status": "ok"])
            } catch {
                reject("error", self.errorMessage(error), error)
            }
        }
    }

    // MARK: - Node Info Methods

    @objc(nodeId:rejecter:)
    func nodeId(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        let nodeId = node.nodeId()
        resolve(["nodeId": nodeId])
    }

    @objc(status:rejecter:)
    func status(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        let status = node.status()
        resolve([
            "isRunning": status.isRunning,
            "currentBestBlock_height": status.currentBestBlock.height,
            "currentBestBlock_hash": status.currentBestBlock.blockHash,
            "latestLightningWalletSyncTimestamp": status.latestLightningWalletSyncTimestamp as Any,
            "latestOnchainWalletSyncTimestamp": status.latestOnchainWalletSyncTimestamp as Any,
            "latestFeeRateCacheUpdateTimestamp": status.latestFeeRateCacheUpdateTimestamp as Any,
            "latestRgsSnapshotTimestamp": status.latestRgsSnapshotTimestamp as Any,
            "latestNodeAnnouncementBroadcastTimestamp": status.latestNodeAnnouncementBroadcastTimestamp as Any
        ])
    }

    @objc(listBalances:rejecter:)
    func listBalances(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        let balances = node.listBalances()
        resolve([
            "totalOnchainBalanceSats": balances.totalOnchainBalanceSats,
            "spendableOnchainBalanceSats": balances.spendableOnchainBalanceSats,
            "totalAnchorChannelsReserveSats": balances.totalAnchorChannelsReserveSats,
            "totalLightningBalanceSats": balances.totalLightningBalanceSats,
            "lightningBalances": balances.lightningBalances.map { self.serializeLightningBalance($0) },
            "pendingBalancesFromChannelClosures": balances.pendingBalancesFromChannelClosures.map { self.serializePendingBalance($0) }
        ])
    }

    @objc(networkGraphInfo:rejecter:)
    func networkGraphInfo(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        let graph = node.networkGraph()
        let channelCount = graph.listChannels().count
        let nodeCount = graph.listNodes().count

        resolve([
            "channelCount": channelCount,
            "nodeCount": nodeCount
        ])
    }

    @objc(resetNetworkGraph:rejecter:)
    func resetNetworkGraph(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        DispatchQueue.global(qos: .userInitiated).async {
            do {
                try node.resetNetworkGraph()
                resolve(["status": "ok"])
            } catch {
                reject("error", self.errorMessage(error), error)
            }
        }
    }

    @objc(updateRgsSnapshot:rejecter:)
    func updateRgsSnapshot(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let timestamp = try node.updateRgsSnapshot()
                resolve(["timestamp": timestamp])
            } catch {
                reject("error", self.errorMessage(error), error)
            }
        }
    }

    // MARK: - Recovery Methods

    @objc(sweepRemoteClosedOutputs:feeRateSatsPerVbyte:sleepSeconds:resolver:rejecter:)
    func sweepRemoteClosedOutputs(_ sweepAddress: String, feeRateSatsPerVbyte: NSNumber, sleepSeconds: NSNumber, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        guard let feeRate = toUInt64(feeRateSatsPerVbyte.doubleValue),
              let sleepSecs = toUInt64(sleepSeconds.doubleValue) else {
            reject("error", "Invalid fee rate or sleep seconds", nil)
            return
        }

        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let txHex = try node.sweepRemoteClosedOutputs(sweepAddress: sweepAddress, feeRateSatsPerVbyte: feeRate, sleepSeconds: sleepSecs)
                resolve(["txHex": txHex])
            } catch {
                reject("error", self.errorMessage(error), error)
            }
        }
    }

    // MARK: - Channel Methods

    @objc(listChannels:rejecter:)
    func listChannels(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        let channels = node.listChannels()
        let channelList = channels.map { channel -> [String: Any] in
            var result: [String: Any] = [
                "channelId": channel.channelId,
                "counterpartyNodeId": channel.counterpartyNodeId,
                "channelValueSats": channel.channelValueSats,
                "outboundCapacityMsat": channel.outboundCapacityMsat,
                "inboundCapacityMsat": channel.inboundCapacityMsat,
                "confirmationsRequired": channel.confirmationsRequired as Any,
                "confirmations": channel.confirmations as Any,
                "isOutbound": channel.isOutbound,
                "isChannelReady": channel.isChannelReady,
                "isUsable": channel.isUsable,
                "isAnnounced": channel.isAnnounced,
                "userChannelId": channel.userChannelId,
                "feerateSatPer1000Weight": channel.feerateSatPer1000Weight,
                "counterpartyUnspendablePunishmentReserve": channel.counterpartyUnspendablePunishmentReserve,
                "nextOutboundHtlcLimitMsat": channel.nextOutboundHtlcLimitMsat,
                "nextOutboundHtlcMinimumMsat": channel.nextOutboundHtlcMinimumMsat,
                "inboundHtlcMinimumMsat": channel.inboundHtlcMinimumMsat
            ]
            if let fundingTxo = channel.fundingTxo {
                result["fundingTxo_txid"] = fundingTxo.txid
                result["fundingTxo_vout"] = fundingTxo.vout
            }
            if let unspendablePunishmentReserve = channel.unspendablePunishmentReserve {
                result["unspendablePunishmentReserve"] = unspendablePunishmentReserve
            }
            if let cltvExpiryDelta = channel.cltvExpiryDelta {
                result["cltvExpiryDelta"] = cltvExpiryDelta
            }
            if let counterpartyOutboundHtlcMinimumMsat = channel.counterpartyOutboundHtlcMinimumMsat {
                result["counterpartyOutboundHtlcMinimumMsat"] = counterpartyOutboundHtlcMinimumMsat
            }
            if let counterpartyOutboundHtlcMaximumMsat = channel.counterpartyOutboundHtlcMaximumMsat {
                result["counterpartyOutboundHtlcMaximumMsat"] = counterpartyOutboundHtlcMaximumMsat
            }
            if let counterpartyForwardingInfoFeeBaseMsat = channel.counterpartyForwardingInfoFeeBaseMsat {
                result["counterpartyForwardingInfoFeeBaseMsat"] = counterpartyForwardingInfoFeeBaseMsat
            }
            if let counterpartyForwardingInfoFeeProportionalMillionths = channel.counterpartyForwardingInfoFeeProportionalMillionths {
                result["counterpartyForwardingInfoFeeProportionalMillionths"] = counterpartyForwardingInfoFeeProportionalMillionths
            }
            if let counterpartyForwardingInfoCltvExpiryDelta = channel.counterpartyForwardingInfoCltvExpiryDelta {
                result["counterpartyForwardingInfoCltvExpiryDelta"] = counterpartyForwardingInfoCltvExpiryDelta
            }
            if let forceCloseSpendDelay = channel.forceCloseSpendDelay {
                result["forceCloseSpendDelay"] = forceCloseSpendDelay
            }
            if let inboundHtlcMaximumMsat = channel.inboundHtlcMaximumMsat {
                result["inboundHtlcMaximumMsat"] = inboundHtlcMaximumMsat
            }
            if let shortChannelId = channel.shortChannelId {
                result["shortChannelId"] = String(shortChannelId)
            }
            result["channelCryptoType"] = self.serializeChannelCryptoType(channel.channelCryptoType)
            result["isTruc"] = channel.isTruc
            result["fundingGen"] = Double(channel.fundingGen)
            if let shrincsRemaining = channel.shrincsFundingRemaining {
                result["shrincsFundingRemaining"] = Double(shrincsRemaining)
            }
            return result
        }
        resolve(["channels": channelList])
    }

    @objc(listClosedChannels:rejecter:)
    func listClosedChannels(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        let closedChannels = node.listClosedChannels()
        let channelList = closedChannels.map { channel -> [String: Any] in
            var result: [String: Any] = [
                "channelId": channel.channelId,
                "userChannelId": channel.userChannelId,
                "closedAtTimestamp": channel.closedAtTimestamp
            ]
            if let counterpartyNodeId = channel.counterpartyNodeId {
                result["counterpartyNodeId"] = counterpartyNodeId
            }
            if let fundingTxo = channel.fundingTxo {
                result["fundingTxo_txid"] = fundingTxo.txid
                result["fundingTxo_vout"] = fundingTxo.vout
            }
            if let channelCapacitySats = channel.channelCapacitySats {
                result["channelCapacitySats"] = channelCapacitySats
            }
            if let lastLocalBalanceMsat = channel.lastLocalBalanceMsat {
                result["lastLocalBalanceMsat"] = lastLocalBalanceMsat
            }
            if let closureReason = channel.closureReason {
                result["closureReason"] = serializeClosureReason(closureReason)
            }
            return result
        }
        resolve(["channels": channelList])
    }

    @objc(openChannel:address:channelAmountSats:pushToCounterpartyMsat:announceChannel:resolver:rejecter:)
    func openChannel(_ nodeId: String, address: String, channelAmountSats: NSNumber, pushToCounterpartyMsat: NSNumber, announceChannel: Bool, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        guard let amount = toUInt64(channelAmountSats.doubleValue) else {
            reject("error", "Invalid channel amount", nil)
            return
        }

        // Treat 0 as nil (no push to counterparty)
        guard let pushMsat = optionalPositiveUInt64(pushToCounterpartyMsat) else {
            reject("error", "Invalid push amount", nil)
            return
        }

        do {
            let userChannelId: UserChannelId
            if announceChannel {
                userChannelId = try node.openAnnouncedChannel(
                    nodeId: nodeId,
                    address: address,
                    channelAmountSats: amount,
                    pushToCounterpartyMsat: pushMsat,
                    channelConfig: nil
                )
            } else {
                userChannelId = try node.openChannel(
                    nodeId: nodeId,
                    address: address,
                    channelAmountSats: amount,
                    pushToCounterpartyMsat: pushMsat,
                    channelConfig: nil
                )
            }
            resolve(["userChannelId": userChannelId])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(openChannelFundMax:address:pushToCounterpartyMsat:announceChannel:utxos:resolver:rejecter:)
    func openChannelFundMax(_ nodeId: String, address: String, pushToCounterpartyMsat: NSNumber, announceChannel: Bool, utxos: NSArray?, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        guard let pushMsat = optionalPositiveUInt64(pushToCounterpartyMsat) else {
            reject("error", "Invalid push amount", nil)
            return
        }

        var outpoints: [OutPoint]? = nil
        if let utxosArray = utxos {
            guard let parsed = parseOutPoints(utxosArray) else {
                reject("error", "Invalid vout", nil)
                return
            }
            if !parsed.isEmpty {
                outpoints = parsed
            }
        }

        do {
            let userChannelId: UserChannelId
            if announceChannel {
                userChannelId = try node.openAnnouncedChannelFundMax(
                    nodeId: nodeId,
                    address: address,
                    pushToCounterpartyMsat: pushMsat,
                    channelConfig: nil,
                    utxos: outpoints
                )
            } else {
                userChannelId = try node.openChannelFundMax(
                    nodeId: nodeId,
                    address: address,
                    pushToCounterpartyMsat: pushMsat,
                    channelConfig: nil,
                    utxos: outpoints
                )
            }
            resolve(["userChannelId": userChannelId])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(openChannelWithUtxos:address:channelAmountSats:pushToCounterpartyMsat:announceChannel:utxos:resolver:rejecter:)
    func openChannelWithUtxos(_ nodeId: String, address: String, channelAmountSats: NSNumber, pushToCounterpartyMsat: NSNumber, announceChannel: Bool, utxos: NSArray, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        guard let amount = toUInt64(channelAmountSats.doubleValue) else {
            reject("error", "Invalid channel amount", nil)
            return
        }

        guard let pushMsat = optionalPositiveUInt64(pushToCounterpartyMsat) else {
            reject("error", "Invalid push amount", nil)
            return
        }

        guard let outpoints = parseOutPoints(utxos) else {
            reject("error", "Invalid vout", nil)
            return
        }

        do {
            let userChannelId: UserChannelId
            if announceChannel {
                userChannelId = try node.openAnnouncedChannelWithUtxos(
                    nodeId: nodeId,
                    address: address,
                    channelAmountSats: amount,
                    pushToCounterpartyMsat: pushMsat,
                    channelConfig: nil,
                    utxos: outpoints
                )
            } else {
                userChannelId = try node.openChannelWithUtxos(
                    nodeId: nodeId,
                    address: address,
                    channelAmountSats: amount,
                    pushToCounterpartyMsat: pushMsat,
                    channelConfig: nil,
                    utxos: outpoints
                )
            }
            resolve(["userChannelId": userChannelId])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(closeChannel:counterpartyNodeId:resolver:rejecter:)
    func closeChannel(_ userChannelId: String, counterpartyNodeId: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        do {
            try node.closeChannel(userChannelId: userChannelId, counterpartyNodeId: counterpartyNodeId)
            resolve(["status": "ok"])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(forceCloseChannel:counterpartyNodeId:reason:resolver:rejecter:)
    func forceCloseChannel(_ userChannelId: String, counterpartyNodeId: String, reason: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        do {
            try node.forceCloseChannel(userChannelId: userChannelId, counterpartyNodeId: counterpartyNodeId, reason: reason.isEmpty ? nil : reason)
            resolve(["status": "ok"])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(listPqChannels:rejecter:)
    func listPqChannels(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        let channels = node.listPqChannels()
        let channelList = channels.map { channel -> [String: Any] in
            var result: [String: Any] = [
                "channelId": channel.channelId,
                "counterpartyNodeId": channel.counterpartyNodeId,
                "channelCryptoType": self.serializeChannelCryptoType(channel.channelCryptoType),
                "phase": self.serializePqChannelLifecyclePhase(channel.phase),
                "isOpener": channel.isOpener,
                "fundingSatoshis": Double(channel.fundingSatoshis),
                "localBalanceMsat": Double(channel.localBalanceMsat),
                "remoteBalanceMsat": Double(channel.remoteBalanceMsat),
                "activeHtlcs": Double(channel.activeHtlcs),
                "fundingGen": Double(channel.fundingGen)
            ]
            if let fundingOutpoint = channel.fundingOutpoint {
                result["fundingTxo_txid"] = fundingOutpoint.txid
                result["fundingTxo_vout"] = fundingOutpoint.vout
            }
            if let shrincsRemaining = channel.shrincsFundingRemaining {
                result["shrincsFundingRemaining"] = Double(shrincsRemaining)
            }
            return result
        }
        resolve(["channels": channelList])
    }

    @objc(openPqChannel:fundingSatoshis:pushMsat:preferredType:resolver:rejecter:)
    func openPqChannel(_ nodeId: String, fundingSatoshis: NSNumber, pushMsat: NSNumber, preferredType: String?, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        guard let fundingSats = toUInt64(fundingSatoshis.doubleValue) else {
            reject("error", "Invalid funding amount", nil)
            return
        }

        guard let pushAmount = toUInt64(pushMsat.doubleValue) else {
            reject("error", "Invalid push amount", nil)
            return
        }

        var parsedPreferredType: ChannelCryptoType? = nil
        if let preferred = preferredType, !preferred.isEmpty {
            guard let parsed = parseChannelCryptoType(preferred) else {
                reject("error", "Unknown channel crypto type: \(preferred)", nil)
                return
            }
            parsedPreferredType = parsed
        }

        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let channelId = try node.openPqChannel(
                    nodeId: nodeId,
                    fundingSatoshis: fundingSats,
                    pushMsat: pushAmount,
                    preferredType: parsedPreferredType
                )
                resolve(["channelId": channelId])
            } catch {
                reject("error", self.errorMessage(error), error)
            }
        }
    }

    @objc(closePqChannel:destinationAddress:feeSatoshis:useEmergencyShrincs:resolver:rejecter:)
    func closePqChannel(_ channelId: String, destinationAddress: String, feeSatoshis: NSNumber, useEmergencyShrincs: Bool, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        guard let feeSats = toUInt64(feeSatoshis.doubleValue) else {
            reject("error", "Invalid fee amount", nil)
            return
        }

        DispatchQueue.global(qos: .userInitiated).async {
            do {
                try node.closePqChannel(
                    channelId: channelId,
                    destinationAddress: destinationAddress,
                    feeSatoshis: feeSats,
                    useEmergencyShrincs: useEmergencyShrincs
                )
                resolve(["status": "ok"])
            } catch {
                reject("error", self.errorMessage(error), error)
            }
        }
    }

    // MARK: - On-chain Methods

    @objc(newOnchainAddress:rejecter:)
    func newOnchainAddress(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        do {
            let onchain = node.onchainPayment()
            let address = try onchain.newAddress()
            resolve(["address": address])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(newOnchainAddressWithType:resolver:rejecter:)
    func newOnchainAddressWithType(_ addressType: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        let typeEnum: OnchainAddressType
        switch addressType.lowercased() {
        case "p2wpkh":
            typeEnum = .p2wpkh
        case "p2mr":
            typeEnum = .p2mr
        case "p2mr_triple_bagged", "p2mrtriplebagged":
            typeEnum = .p2mrTripleBagged
        case "p2mr_double_protection", "p2mrdoubleprotection":
            typeEnum = .p2mrDoubleProtection
        case "p2mr_lowest_fee", "p2mrlowestfee":
            typeEnum = .p2mrLowestFee
        default:
            reject("error", "Unknown on-chain address type: \(addressType)", nil)
            return
        }

        do {
            let address = try node.onchainPayment().newAddressWithType(addressType: typeEnum)
            resolve(["address": address])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(p2mrSpendPath:rejecter:)
    func p2mrSpendPath(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        let spendPath = node.onchainPayment().p2mrSpendPath()
        switch spendPath {
        case .hybrid:
            resolve(["spendPath": "hybrid"])
        case .tripleBagged:
            resolve(["spendPath": "triple_bagged"])
        case .shrincs:
            resolve(["spendPath": "shrincs"])
        case .ecc:
            resolve(["spendPath": "ecc"])
        case .p521:
            resolve(["spendPath": "p521"])
        case nil:
            resolve(["spendPath": NSNull()])
        }
    }

    @objc(pqP2pConfig:rejecter:)
    func pqP2pConfig(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        let cfg = node.pqP2pConfig()
        resolve([
            "transportMode": serializePqTransportMode(cfg.transportMode),
            "onionMode": serializePqOnionMode(cfg.onionMode)
        ])
    }

    @objc(pqMlkemPubkey:rejecter:)
    func pqMlkemPubkey(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        if let pk = node.pqMlkemPubkey() {
            resolve(["publicKey": bytesToHex(pk)])
        } else {
            resolve(["publicKey": NSNull()])
        }
    }

    @objc(pqNodeAnnouncementTlv:rejecter:)
    func pqNodeAnnouncementTlv(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        if let tlv = node.pqNodeAnnouncementTlv() {
            resolve(["tlv": bytesToHex(tlv)])
        } else {
            resolve(["tlv": NSNull()])
        }
    }

    @objc(pqGossipPubkey:rejecter:)
    func pqGossipPubkey(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        if let pk = node.pqGossipPubkey() {
            resolve(["publicKey": bytesToHex(pk)])
        } else {
            resolve(["publicKey": NSNull()])
        }
    }

    @objc(pqGossipNodeTlv:rejecter:)
    func pqGossipNodeTlv(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        if let tlv = node.pqGossipNodeTlv() {
            resolve(["tlv": bytesToHex(tlv)])
        } else {
            resolve(["tlv": NSNull()])
        }
    }

    @objc(setP2mrSpendPath:resolver:rejecter:)
    func setP2mrSpendPath(_ spendPath: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        guard let spendPathEnum = parseP2mrSpendPath(spendPath) else {
            reject("error", "Unknown P2MR spend path: \(spendPath)", nil)
            return
        }

        do {
            try node.onchainPayment().setP2mrSpendPath(spendPath: spendPathEnum)
            resolve(["status": "ok"])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(shrincsPublicKey:rejecter:)
    func shrincsPublicKey(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        if let pk = node.onchainPayment().shrincsPublicKey() {
            resolve(["publicKey": pk])
        } else {
            resolve(["publicKey": NSNull()])
        }
    }

    @objc(shrincsKeyState:rejecter:)
    func shrincsKeyState(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        do {
            let state = try node.onchainPayment().shrincsKeyState()
            switch state {
            case .stateful(let nextCounter, let remaining):
                resolve([
                    "state": "stateful",
                    "nextCounter": Double(nextCounter),
                    "remaining": Double(remaining)
                ])
            case .stateless:
                resolve(["state": "stateless"])
            case .exhausted:
                resolve(["state": "exhausted"])
            case nil:
                resolve(["state": NSNull()])
            }
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(sendToOnchainAddress:amountSats:resolver:rejecter:)
    func sendToOnchainAddress(_ address: String, amountSats: NSNumber, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        guard let amount = toUInt64(amountSats.doubleValue) else {
            reject("error", "Invalid amount", nil)
            return
        }

        do {
            let onchain = node.onchainPayment()
            let txid = try onchain.sendToAddress(address: address, amountSats: amount, feeRate: nil)
            resolve(["txid": txid])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(sendAllToOnchainAddress:retainReserve:resolver:rejecter:)
    func sendAllToOnchainAddress(_ address: String, retainReserve: Bool, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        do {
            let onchain = node.onchainPayment()
            let txid = try onchain.sendAllToAddress(address: address, retainReserve: retainReserve, feeRate: nil)
            resolve(["txid": txid])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(listUtxos:rejecter:)
    func listUtxos(resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        do {
            let onchain = node.onchainPayment()
            let utxos = try onchain.listUtxos()
            let utxoList = utxos.map { utxo -> [String: Any] in
                return [
                    "txid": utxo.txid,
                    "vout": utxo.vout,
                    "value_sats": utxo.valueSats,
                    "address": utxo.address,
                    "is_spent": utxo.isSpent
                ]
            }
            resolve(["utxos": utxoList])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(sendToOnchainAddressWithUtxos:amountSats:utxos:resolver:rejecter:)
    func sendToOnchainAddressWithUtxos(_ address: String, amountSats: NSNumber, utxos: NSArray, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        guard let amount = toUInt64(amountSats.doubleValue) else {
            reject("error", "Invalid amount", nil)
            return
        }

        guard let outpoints = parseOutPoints(utxos) else {
            reject("error", "Invalid vout", nil)
            return
        }

        do {
            let onchain = node.onchainPayment()
            let txid = try onchain.sendToAddressWithUtxos(address: address, amountSats: amount, utxos: outpoints, feeRate: nil)
            resolve(["txid": txid])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(sendAllToOnchainAddressWithUtxos:retainReserve:utxos:resolver:rejecter:)
    func sendAllToOnchainAddressWithUtxos(_ address: String, retainReserve: Bool, utxos: NSArray, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        guard let outpoints = parseOutPoints(utxos) else {
            reject("error", "Invalid vout", nil)
            return
        }

        do {
            let onchain = node.onchainPayment()
            let txid = try onchain.sendAllToAddressWithUtxos(address: address, retainReserves: retainReserve, utxos: outpoints, feeRate: nil)
            resolve(["txid": txid])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    // MARK: - Route Parameters Helper

    private func buildRouteParameters(maxTotalRoutingFeeMsat: Double, maxPathCount: Double) -> RouteParametersConfig? {
        let hasFeeMsat = maxTotalRoutingFeeMsat >= 0
        let hasPathCount = maxPathCount >= 0
        guard hasFeeMsat || hasPathCount else { return nil }
        // Both are upper limits, so one too large for its type becomes the largest
        return RouteParametersConfig(
            maxTotalRoutingFeeMsat: hasFeeMsat ? (toUInt64(maxTotalRoutingFeeMsat) ?? UInt64.max) : nil,
            maxTotalCltvExpiryDelta: 1008,
            maxPathCount: hasPathCount ? (UInt8(exactly: maxPathCount.rounded(.towardZero)) ?? UInt8.max) : 10,
            maxChannelSaturationPowerOfHalf: 2
        )
    }

    private func optionalTimeoutSecs(_ value: Double) -> UInt64? {
        guard value > 0 else { return nil }
        return UInt64(exactly: value)
    }

    // UInt64(_:) and UInt32(_:) trap on a Double that is NaN, negative or too
    // large for the type instead of throwing, so the catch blocks below never
    // see it and the app terminates. Some of these values come from outside
    // the app (e.g. the amount and expiry of an NWC make_invoice request), so
    // convert with the failable initialisers and reject the promise instead.
    private func toUInt64(_ value: Double) -> UInt64? {
        return UInt64(exactly: value.rounded(.towardZero))
    }

    private func toUInt32(_ value: Double) -> UInt32? {
        return UInt32(exactly: value.rounded(.towardZero))
    }

    // Optional amount that is only set when positive, e.g. the push amount of
    // a channel open. The outer optional is nil when the value does not fit.
    private func optionalPositiveUInt64(_ value: NSNumber) -> UInt64?? {
        guard value.doubleValue > 0 else { return .some(nil) }
        guard let converted = toUInt64(value.doubleValue) else { return .none }
        return .some(converted > 0 ? converted : nil)
    }

    // Returns nil when a vout is negative or too large for UInt32
    private func parseOutPoints(_ utxos: NSArray) -> [OutPoint]? {
        var outpoints: [OutPoint] = []
        for item in utxos {
            if let dict = item as? [String: Any],
               let txid = dict["txid"] as? String,
               let vout = dict["vout"] as? NSNumber {
                guard let voutValue = toUInt32(vout.doubleValue) else { return nil }
                outpoints.append(OutPoint(txid: txid, vout: voutValue))
            }
        }
        return outpoints
    }

    // MARK: - BOLT11 Payment Methods

    @objc(receiveBolt11:invoiceDescription:expirySecs:resolver:rejecter:)
    func receiveBolt11(_ amountMsat: Double, invoiceDescription: String, expirySecs: Double, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        guard let amount = toUInt64(amountMsat), let expiry = toUInt32(expirySecs) else {
            reject("error", "Invalid amount or expiry", nil)
            return
        }

        do {
            let bolt11 = node.bolt11Payment()
            let descriptionObj = Bolt11InvoiceDescription.direct(description: invoiceDescription)
            let invoice = try bolt11.receive(amountMsat: amount, description: descriptionObj, expirySecs: expiry)
            resolve(["invoice": invoice.description])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(receiveVariableAmountBolt11:expirySecs:resolver:rejecter:)
    func receiveVariableAmountBolt11(_ invoiceDescription: String, expirySecs: Double, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        guard let expiry = toUInt32(expirySecs) else {
            reject("error", "Invalid expiry", nil)
            return
        }

        do {
            let bolt11 = node.bolt11Payment()
            let descriptionObj = Bolt11InvoiceDescription.direct(description: invoiceDescription)
            let invoice = try bolt11.receiveVariableAmount(description: descriptionObj, expirySecs: expiry)
            resolve(["invoice": invoice.description])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    // The invoice carries the hash of its description, not the text. The hash
    // is the hex SHA-256 that Bolt11InvoiceDescription.hash expects.
    @objc(receiveBolt11WithDescriptionHash:descriptionHash:expirySecs:resolver:rejecter:)
    func receiveBolt11WithDescriptionHash(_ amountMsat: Double, descriptionHash: String, expirySecs: Double, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        guard let amount = toUInt64(amountMsat), let expiry = toUInt32(expirySecs) else {
            reject("error", "Invalid amount or expiry", nil)
            return
        }

        do {
            let bolt11 = node.bolt11Payment()
            let descriptionObj = Bolt11InvoiceDescription.hash(hash: descriptionHash)
            let invoice = try bolt11.receive(amountMsat: amount, description: descriptionObj, expirySecs: expiry)
            resolve(["invoice": invoice.description])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(receiveVariableAmountBolt11WithDescriptionHash:expirySecs:resolver:rejecter:)
    func receiveVariableAmountBolt11WithDescriptionHash(_ descriptionHash: String, expirySecs: Double, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        guard let expiry = toUInt32(expirySecs) else {
            reject("error", "Invalid expiry", nil)
            return
        }

        do {
            let bolt11 = node.bolt11Payment()
            let descriptionObj = Bolt11InvoiceDescription.hash(hash: descriptionHash)
            let invoice = try bolt11.receiveVariableAmount(description: descriptionObj, expirySecs: expiry)
            resolve(["invoice": invoice.description])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(sendBolt11:maxTotalRoutingFeeMsat:maxPathCount:paymentTimeoutSecs:resolver:rejecter:)
    func sendBolt11(_ invoice: String, maxTotalRoutingFeeMsat: Double, maxPathCount: Double, paymentTimeoutSecs: Double, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        let routeParams = buildRouteParameters(maxTotalRoutingFeeMsat: maxTotalRoutingFeeMsat, maxPathCount: maxPathCount)
        let timeoutSecs = optionalTimeoutSecs(paymentTimeoutSecs)

        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let bolt11 = node.bolt11Payment()
                let bolt11Invoice = try Bolt11Invoice.fromStr(invoiceStr: invoice)
                let paymentId = try bolt11.send(invoice: bolt11Invoice, routeParameters: routeParams, paymentTimeoutSecs: timeoutSecs)
                resolve(["paymentId": paymentId])
            } catch {
                reject("error", self.errorMessage(error), error)
            }
        }
    }

    @objc(sendBolt11UsingAmount:amountMsat:maxTotalRoutingFeeMsat:maxPathCount:paymentTimeoutSecs:resolver:rejecter:)
    func sendBolt11UsingAmount(_ invoice: String, amountMsat: Double, maxTotalRoutingFeeMsat: Double, maxPathCount: Double, paymentTimeoutSecs: Double, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        guard let amount = toUInt64(amountMsat) else {
            reject("error", "Invalid amount", nil)
            return
        }

        let routeParams = buildRouteParameters(maxTotalRoutingFeeMsat: maxTotalRoutingFeeMsat, maxPathCount: maxPathCount)
        let timeoutSecs = optionalTimeoutSecs(paymentTimeoutSecs)

        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let bolt11 = node.bolt11Payment()
                let bolt11Invoice = try Bolt11Invoice.fromStr(invoiceStr: invoice)
                let paymentId = try bolt11.sendUsingAmount(invoice: bolt11Invoice, amountMsat: amount, routeParameters: routeParams, paymentTimeoutSecs: timeoutSecs)
                resolve(["paymentId": paymentId])
            } catch {
                reject("error", self.errorMessage(error), error)
            }
        }
    }

    // MARK: - Probe Methods

    @objc(sendBolt11Probes:maxTotalRoutingFeeMsat:maxPathCount:resolver:rejecter:)
    func sendBolt11Probes(_ invoice: String, maxTotalRoutingFeeMsat: Double, maxPathCount: Double, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        let routeParams = buildRouteParameters(maxTotalRoutingFeeMsat: maxTotalRoutingFeeMsat, maxPathCount: maxPathCount)

        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let bolt11 = node.bolt11Payment()
                let bolt11Invoice = try Bolt11Invoice.fromStr(invoiceStr: invoice)
                try bolt11.sendProbes(invoice: bolt11Invoice, routeParameters: routeParams)
                resolve(nil)
            } catch {
                reject("error", self.errorMessage(error), error)
            }
        }
    }

    @objc(sendBolt11ProbesUsingAmount:amountMsat:maxTotalRoutingFeeMsat:maxPathCount:resolver:rejecter:)
    func sendBolt11ProbesUsingAmount(_ invoice: String, amountMsat: Double, maxTotalRoutingFeeMsat: Double, maxPathCount: Double, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        guard let amount = toUInt64(amountMsat) else {
            reject("error", "Invalid amount", nil)
            return
        }

        let routeParams = buildRouteParameters(maxTotalRoutingFeeMsat: maxTotalRoutingFeeMsat, maxPathCount: maxPathCount)

        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let bolt11 = node.bolt11Payment()
                let bolt11Invoice = try Bolt11Invoice.fromStr(invoiceStr: invoice)
                try bolt11.sendProbesUsingAmount(invoice: bolt11Invoice, amountMsat: amount, routeParameters: routeParams)
                resolve(nil)
            } catch {
                reject("error", self.errorMessage(error), error)
            }
        }
    }

    // MARK: - Spontaneous Payment Methods

    @objc(sendSpontaneousPayment:amountMsat:maxTotalRoutingFeeMsat:maxPathCount:paymentTimeoutSecs:resolver:rejecter:)
    func sendSpontaneousPayment(_ nodeId: String, amountMsat: Double, maxTotalRoutingFeeMsat: Double, maxPathCount: Double, paymentTimeoutSecs: Double, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        guard let amount = toUInt64(amountMsat) else {
            reject("error", "Invalid amount", nil)
            return
        }

        let routeParams = buildRouteParameters(maxTotalRoutingFeeMsat: maxTotalRoutingFeeMsat, maxPathCount: maxPathCount)
        let timeoutSecs = optionalTimeoutSecs(paymentTimeoutSecs)

        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let paymentId = try node.spontaneousPayment().send(amountMsat: amount, nodeId: nodeId, routeParameters: routeParams, paymentTimeoutSecs: timeoutSecs)
                resolve(["paymentId": paymentId])
            } catch {
                reject("error", self.errorMessage(error), error)
            }
        }
    }

    // MARK: - BOLT12 Payment Methods

    @objc(bolt12Receive:description:expirySecs:resolver:rejecter:)
    func bolt12Receive(_ amountMsat: Double, description: String, expirySecs: Double, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        guard let amount = toUInt64(amountMsat) else {
            reject("error", "Invalid amount", nil)
            return
        }
        var expiry: UInt32? = nil
        if expirySecs > 0 {
            guard let secs = toUInt32(expirySecs) else {
                reject("error", "Invalid expiry", nil)
                return
            }
            expiry = secs
        }

        do {
            let bolt12 = node.bolt12Payment()
            let offer = try bolt12.receive(amountMsat: amount, description: description, expirySecs: expiry, quantity: nil)
            resolve(["offer": offer.description, "offerId": offer.id()])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(bolt12ReceiveVariableAmount:expirySecs:resolver:rejecter:)
    func bolt12ReceiveVariableAmount(_ description: String, expirySecs: Double, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        var expiry: UInt32? = nil
        if expirySecs > 0 {
            guard let secs = toUInt32(expirySecs) else {
                reject("error", "Invalid expiry", nil)
                return
            }
            expiry = secs
        }

        do {
            let bolt12 = node.bolt12Payment()
            let offer = try bolt12.receiveVariableAmount(description: description, expirySecs: expiry)
            resolve(["offer": offer.description, "offerId": offer.id()])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(bolt12Send:payerNote:maxTotalRoutingFeeMsat:maxPathCount:paymentTimeoutSecs:resolver:rejecter:)
    func bolt12Send(_ offerStr: String, payerNote: String?, maxTotalRoutingFeeMsat: Double, maxPathCount: Double, paymentTimeoutSecs: Double, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        let routeParams = buildRouteParameters(maxTotalRoutingFeeMsat: maxTotalRoutingFeeMsat, maxPathCount: maxPathCount)
        let timeoutSecs = optionalTimeoutSecs(paymentTimeoutSecs)

        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let bolt12 = node.bolt12Payment()
                let offer = try Offer.fromStr(offerStr: offerStr)
                let paymentId = try bolt12.send(offer: offer, quantity: nil, payerNote: payerNote, routeParameters: routeParams, paymentTimeoutSecs: timeoutSecs)
                resolve(["paymentId": paymentId])
            } catch {
                reject("error", self.errorMessage(error), error)
            }
        }
    }

    @objc(bolt12SendUsingAmount:amountMsat:payerNote:maxTotalRoutingFeeMsat:maxPathCount:paymentTimeoutSecs:resolver:rejecter:)
    func bolt12SendUsingAmount(_ offerStr: String, amountMsat: Double, payerNote: String?, maxTotalRoutingFeeMsat: Double, maxPathCount: Double, paymentTimeoutSecs: Double, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        guard let amount = toUInt64(amountMsat) else {
            reject("error", "Invalid amount", nil)
            return
        }

        let routeParams = buildRouteParameters(maxTotalRoutingFeeMsat: maxTotalRoutingFeeMsat, maxPathCount: maxPathCount)
        let timeoutSecs = optionalTimeoutSecs(paymentTimeoutSecs)

        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let bolt12 = node.bolt12Payment()
                let offer = try Offer.fromStr(offerStr: offerStr)
                let paymentId = try bolt12.sendUsingAmount(offer: offer, amountMsat: amount, quantity: nil, payerNote: payerNote, routeParameters: routeParams, paymentTimeoutSecs: timeoutSecs)
                resolve(["paymentId": paymentId])
            } catch {
                reject("error", self.errorMessage(error), error)
            }
        }
    }

    @objc(bolt12InitiateRefund:expirySecs:maxTotalRoutingFeeMsat:maxPathCount:paymentTimeoutSecs:resolver:rejecter:)
    func bolt12InitiateRefund(_ amountMsat: Double, expirySecs: Double, maxTotalRoutingFeeMsat: Double, maxPathCount: Double, paymentTimeoutSecs: Double, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        guard let amount = toUInt64(amountMsat), let expiry = toUInt32(expirySecs) else {
            reject("error", "Invalid amount or expiry", nil)
            return
        }

        let routeParams = buildRouteParameters(maxTotalRoutingFeeMsat: maxTotalRoutingFeeMsat, maxPathCount: maxPathCount)
        let timeoutSecs = optionalTimeoutSecs(paymentTimeoutSecs)

        do {
            let bolt12 = node.bolt12Payment()
            let refund = try bolt12.initiateRefund(amountMsat: amount, expirySecs: expiry, quantity: nil, payerNote: nil, routeParameters: routeParams, paymentTimeoutSecs: timeoutSecs)
            resolve(["refund": refund.description])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(bolt12RequestRefundPayment:resolver:rejecter:)
    func bolt12RequestRefundPayment(_ refundStr: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        do {
            let bolt12 = node.bolt12Payment()
            let refund = try Refund.fromStr(refundStr: refundStr)
            let invoice = try bolt12.requestRefundPayment(refund: refund)
            // ldk-node stores the refund payment under the invoice's payment
            // hash, so JS can wait for this payment by that id.
            resolve([
                "invoice": String(describing: invoice),
                "paymentHash": invoice.paymentHash()
            ])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(bolt12DecodeOffer:resolver:rejecter:)
    func bolt12DecodeOffer(_ offerStr: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        // Pure decode via Offer.fromStr: no node required, no messages sent.
        // Feeds the offer review screen shown before an offer payment is
        // dispatched, so it must never itself initiate a payment.
        do {
            let offer = try Offer.fromStr(offerStr: offerStr)
            var result: [String: Any] = [
                "offerId": offer.id(),
                "isExpired": offer.isExpired(),
                "expectsQuantity": offer.expectsQuantity()
            ]
            if let description = offer.offerDescription() {
                result["description"] = description
            }
            if let issuer = offer.issuer() {
                result["issuer"] = issuer
            }
            if let issuerSigningPubkey = offer.issuerSigningPubkey() {
                result["issuerSigningPubkey"] = issuerSigningPubkey
            }
            if let absoluteExpirySeconds = offer.absoluteExpirySeconds() {
                result["absoluteExpirySeconds"] = Double(absoluteExpirySeconds)
            }
            if let amount = offer.amount() {
                switch amount {
                case .bitcoin(let amountMsats):
                    result["amountType"] = "bitcoin"
                    result["amountMsats"] = Double(amountMsats)
                case .currency(let iso4217Code, let currencyAmount):
                    result["amountType"] = "currency"
                    result["iso4217Code"] = iso4217Code
                    result["currencyAmount"] = Double(currencyAmount)
                }
            }
            resolve(result)
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    // MARK: - Payment Methods

    @objc(listPayments:rejecter:)
    func listPayments(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        let payments = node.listPayments()
        let paymentList = payments.map { payment -> [String: Any] in
            return [
                "id": payment.id,
                "kind": self.serializePaymentKind(payment.kind),
                "amountMsat": payment.amountMsat as Any,
                "feePaidMsat": payment.feePaidMsat as Any,
                "direction": self.serializePaymentDirection(payment.direction),
                "status": self.serializePaymentStatus(payment.status),
                "latestUpdateTimestamp": payment.latestUpdateTimestamp
            ]
        }
        resolve(["payments": paymentList])
    }

    // MARK: - Peer Methods

    @objc(connect:address:persist:resolver:rejecter:)
    func connect(_ nodeId: String, address: String, persist: Bool, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        do {
            try node.connect(nodeId: nodeId, address: address, persist: persist)
            resolve(["status": "ok"])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(connectPq:mlkemPubkeyHex:address:resolver:rejecter:)
    func connectPq(_ nodeId: String, mlkemPubkeyHex: String, address: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        guard let mlkemEk = hexToBytes(mlkemPubkeyHex) else {
            reject("error", "Invalid ML-KEM public key hex", nil)
            return
        }

        DispatchQueue.global(qos: .userInitiated).async {
            do {
                try node.connectPq(nodeId: nodeId, mlkemEk: mlkemEk, address: address)
                resolve(["status": "ok"])
            } catch {
                reject("error", self.errorMessage(error), error)
            }
        }
    }

    @objc(disconnect:resolver:rejecter:)
    func disconnect(_ nodeId: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        do {
            try node.disconnect(nodeId: nodeId)
            resolve(["status": "ok"])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(listPeers:rejecter:)
    func listPeers(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        let peers = node.listPeers()
        let peerList = peers.map { peer -> [String: Any] in
            return [
                "nodeId": peer.nodeId,
                "address": peer.address,
                "isConnected": peer.isConnected
            ]
        }
        resolve(["peers": peerList])
    }

    @objc(peerUsesPqTransport:resolver:rejecter:)
    func peerUsesPqTransport(_ nodeId: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        if let usesPq = node.peerUsesPqTransport(nodeId: nodeId) {
            resolve(["usesPq": usesPq])
        } else {
            resolve(["usesPq": NSNull()])
        }
    }

    // MARK: - Event Methods

    @objc(nextEvent:rejecter:)
    func nextEvent(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        if let event = node.nextEvent() {
            resolve(["event": serializeEvent(event)])
        } else {
            resolve(["event": NSNull()])
        }
    }

    @objc(eventHandled:rejecter:)
    func eventHandled(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        do {
            try node.eventHandled()
            resolve(["status": "ok"])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    // MARK: - LSPS1 Methods

    @objc(lsps1RequestChannel:clientBalanceSat:channelExpiryBlocks:announceChannel:resolver:rejecter:)
    func lsps1RequestChannel(_ lspBalanceSat: Double, clientBalanceSat: Double, channelExpiryBlocks: Double, announceChannel: Bool, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        guard let lspBalance = toUInt64(lspBalanceSat),
              let clientBalance = toUInt64(clientBalanceSat),
              let expiryBlocks = toUInt32(channelExpiryBlocks) else {
            reject("error", "Invalid balance or expiry", nil)
            return
        }

        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let lsps1 = node.lsps1Liquidity()
                let orderStatus = try lsps1.requestChannel(
                    lspBalanceSat: lspBalance,
                    clientBalanceSat: clientBalance,
                    channelExpiryBlocks: expiryBlocks,
                    announceChannel: announceChannel
                )
                resolve(self.serializeLsps1OrderStatus(orderStatus))
            } catch {
                reject("error", self.errorMessage(error), error)
            }
        }
    }

    @objc(lsps1CheckOrderStatus:resolver:rejecter:)
    func lsps1CheckOrderStatus(_ orderId: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let lsps1 = node.lsps1Liquidity()
                // Lsps1OrderId is a String typealias
                let orderStatus = try lsps1.checkOrderStatus(orderId: orderId)
                resolve(self.serializeLsps1OrderStatus(orderStatus))
            } catch {
                reject("error", self.errorMessage(error), error)
            }
        }
    }

    // MARK: - LSPS7 Methods

    @objc(lsps7GetExtendableChannels:rejecter:)
    func lsps7GetExtendableChannels(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let lsps7 = node.lsps7Liquidity()
                let channels = try lsps7.getExtendableChannels()
                let result = channels.map { self.serializeLsps7ExtendableChannel($0) }
                resolve(result)
            } catch {
                reject("error", self.errorMessage(error), error)
            }
        }
    }

    @objc(lsps7CreateOrder:channelExtensionExpiryBlocks:token:refundOnchainAddress:resolver:rejecter:)
    func lsps7CreateOrder(_ shortChannelId: String, channelExtensionExpiryBlocks: Double, token: String?, refundOnchainAddress: String?, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        guard let expiryBlocks = toUInt32(channelExtensionExpiryBlocks) else {
            reject("error", "Invalid expiry", nil)
            return
        }

        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let lsps7 = node.lsps7Liquidity()
                let response = try lsps7.createOrder(
                    shortChannelId: shortChannelId,
                    channelExtensionExpiryBlocks: expiryBlocks,
                    token: token,
                    refundOnchainAddress: refundOnchainAddress
                )
                resolve(self.serializeLsps7OrderResponse(response))
            } catch {
                reject("error", self.errorMessage(error), error)
            }
        }
    }

    @objc(lsps7CheckOrderStatus:resolver:rejecter:)
    func lsps7CheckOrderStatus(_ orderId: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        DispatchQueue.global(qos: .userInitiated).async {
            do {
                let lsps7 = node.lsps7Liquidity()
                let response = try lsps7.checkOrderStatus(orderId: orderId)
                resolve(self.serializeLsps7OrderResponse(response))
            } catch {
                reject("error", self.errorMessage(error), error)
            }
        }
    }

    // MARK: - Message Signing Methods

    @objc(signMessage:resolver:rejecter:)
    func signMessage(_ message: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        let messageBytes = Array(message.utf8)
        do {
            let signature = try node.signMessage(msg: messageBytes)
            resolve(["signature": signature])
        } catch {
            reject("error", self.errorMessage(error), error)
        }
    }

    @objc(verifySignature:signature:publicKey:resolver:rejecter:)
    func verifySignature(_ message: String, signature: String, publicKey: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
        guard let node = self.getNode() else {
            reject("error", "Node not initialized", nil)
            return
        }

        // Validate public key: must be 66-char hex (compressed secp256k1)
        guard publicKey.count == 66,
              publicKey.allSatisfy({ $0.isHexDigit }) else {
            reject("error", "Invalid public key format", nil)
            return
        }

        // Validate signature is non-empty
        guard !signature.isEmpty else {
            reject("error", "Signature cannot be empty", nil)
            return
        }

        let messageBytes = Array(message.utf8)
        let isValid = node.verifySignature(msg: messageBytes, sig: signature, pkey: publicKey)
        resolve(["valid": isValid])
    }

    // MARK: - Helper Methods

    private func serializeEvent(_ event: Event) -> [String: Any] {
        switch event {
        case .paymentSuccessful(let paymentId, let paymentHash, let paymentPreimage, let feePaidMsat):
            return [
                "type": "paymentSuccessful",
                "paymentId": paymentId as Any,
                "paymentHash": paymentHash,
                "paymentPreimage": paymentPreimage as Any,
                "feePaidMsat": feePaidMsat as Any
            ]
        case .paymentFailed(let paymentId, let paymentHash, let reason):
            return [
                "type": "paymentFailed",
                "paymentId": paymentId as Any,
                "paymentHash": paymentHash as Any,
                "reason": reason.map { serializePaymentFailureReason($0) } as Any
            ]
        case .paymentReceived(let paymentId, let paymentHash, let amountMsat, _):
            return [
                "type": "paymentReceived",
                "paymentId": paymentId as Any,
                "paymentHash": paymentHash,
                "amountMsat": amountMsat
            ]
        case .paymentClaimable(let paymentId, let paymentHash, let claimableAmountMsat, let claimDeadline, _):
            return [
                "type": "paymentClaimable",
                "paymentId": paymentId,
                "paymentHash": paymentHash,
                "claimableAmountMsat": claimableAmountMsat,
                "claimDeadline": claimDeadline as Any
            ]
        case .channelPending(let channelId, let userChannelId, let formerTemporaryChannelId, let counterpartyNodeId, let fundingTxo):
            return [
                "type": "channelPending",
                "channelId": channelId,
                "userChannelId": userChannelId,
                "formerTemporaryChannelId": formerTemporaryChannelId,
                "counterpartyNodeId": counterpartyNodeId,
                "fundingTxo": ["txid": fundingTxo.txid, "vout": fundingTxo.vout]
            ]
        case .channelReady(let channelId, let userChannelId, let counterpartyNodeId, let fundingTxo):
            return [
                "type": "channelReady",
                "channelId": channelId,
                "userChannelId": userChannelId,
                "counterpartyNodeId": counterpartyNodeId as Any,
                "fundingTxo": fundingTxo.map { ["txid": $0.txid, "vout": $0.vout] } as Any
            ]
        case .channelClosed(let channelId, let userChannelId, let counterpartyNodeId, let reason):
            return [
                "type": "channelClosed",
                "channelId": channelId,
                "userChannelId": userChannelId,
                "counterpartyNodeId": counterpartyNodeId as Any,
                "reason": reason.map { serializeClosureReason($0) } as Any
            ]
        case .paymentForwarded(let prevChannelId, let nextChannelId, let prevUserChannelId, let nextUserChannelId, let prevNodeId, let nextNodeId, let totalFeeEarnedMsat, let skimmedFeeMsat, let claimFromOnchainTx, let outboundAmountForwardedMsat):
            return [
                "type": "paymentForwarded",
                "prevChannelId": prevChannelId,
                "nextChannelId": nextChannelId,
                "prevUserChannelId": prevUserChannelId as Any,
                "nextUserChannelId": nextUserChannelId as Any,
                "prevNodeId": prevNodeId as Any,
                "nextNodeId": nextNodeId as Any,
                "totalFeeEarnedMsat": totalFeeEarnedMsat as Any,
                "skimmedFeeMsat": skimmedFeeMsat as Any,
                "claimFromOnchainTx": claimFromOnchainTx,
                "outboundAmountForwardedMsat": outboundAmountForwardedMsat as Any
            ]
        case .splicePending(let channelId, let userChannelId, let counterpartyNodeId, let newFundingTxo):
            return [
                "type": "splicePending",
                "channelId": channelId,
                "userChannelId": userChannelId,
                "counterpartyNodeId": counterpartyNodeId,
                "newFundingTxo": ["txid": newFundingTxo.txid, "vout": newFundingTxo.vout]
            ]
        case .spliceFailed(let channelId, let userChannelId, let counterpartyNodeId, let abandonedFundingTxo):
            return [
                "type": "spliceFailed",
                "channelId": channelId,
                "userChannelId": userChannelId,
                "counterpartyNodeId": counterpartyNodeId,
                "abandonedFundingTxo": abandonedFundingTxo.map { ["txid": $0.txid, "vout": $0.vout] } as Any
            ]
        }
    }

    private func serializePaymentFailureReason(_ reason: PaymentFailureReason) -> String {
        switch reason {
        case .recipientRejected:
            return "recipientRejected"
        case .userAbandoned:
            return "userAbandoned"
        case .retriesExhausted:
            return "retriesExhausted"
        case .paymentExpired:
            return "paymentExpired"
        case .routeNotFound:
            return "routeNotFound"
        case .unexpectedError:
            return "unexpectedError"
        case .unknownRequiredFeatures:
            return "unknownRequiredFeatures"
        case .invoiceRequestExpired:
            return "invoiceRequestExpired"
        case .invoiceRequestRejected:
            return "invoiceRequestRejected"
        case .blindedPathCreationFailed:
            return "blindedPathCreationFailed"
        @unknown default:
            return "unknown"
        }
    }

    private func errorMessage(_ error: Error) -> String {
        if let nodeError = error as? NodeError {
            switch nodeError {
            case .ChannelCreationFailed(let message):
                return message
            default:
                // All NodeError cases have (message: String)
                // Extract via Mirror to avoid exhaustive switch
                let mirror = Mirror(reflecting: nodeError)
                if let firstChild = mirror.children.first,
                   let message = firstChild.value as? String {
                    return message
                }
                return "\(nodeError)"
            }
        }
        if let buildError = error as? BuildError {
            // All BuildError cases carry (message: String) — without this,
            // localizedDescription stringifies the whole enum case
            // (e.g. zeus.BuildError.ReadFailed(message: "...")). Mirror-based
            // extraction fails on these labeled payloads, so match exhaustively.
            switch buildError {
            case let .InvalidSystemTime(message),
                 let .InvalidChannelMonitor(message),
                 let .InvalidListeningAddresses(message),
                 let .InvalidAnnouncementAddresses(message),
                 let .InvalidNodeAlias(message),
                 let .RuntimeSetupFailed(message),
                 let .ReadFailed(message),
                 let .WriteFailed(message),
                 let .StoragePathAccessFailed(message),
                 let .KvStoreSetupFailed(message),
                 let .WalletSetupFailed(message),
                 let .LoggerSetupFailed(message),
                 let .NetworkMismatch(message),
                 let .AsyncPaymentsConfigMismatch(message),
                 let .InvalidPqP2pConfig(message):
                return message
            }
        }
        return error.localizedDescription
    }

    private func serializeClosureReason(_ reason: ClosureReason) -> [String: Any] {
        switch reason {
        case .counterpartyForceClosed(let peerMsg):
            return ["type": "counterpartyForceClosed", "peerMessage": "\(peerMsg)"]
        case .holderForceClosed(_, let message):
            return ["type": "holderForceClosed", "peerMessage": message]
        case .legacyCooperativeClosure:
            return ["type": "legacyCooperativeClosure"]
        case .counterpartyInitiatedCooperativeClosure:
            return ["type": "counterpartyInitiatedCooperativeClosure"]
        case .locallyInitiatedCooperativeClosure:
            return ["type": "locallyInitiatedCooperativeClosure"]
        case .commitmentTxConfirmed:
            return ["type": "commitmentTxConfirmed"]
        case .fundingTimedOut:
            return ["type": "fundingTimedOut"]
        case .processingError(let err):
            return ["type": "processingError", "peerMessage": err]
        case .disconnectedPeer:
            return ["type": "disconnectedPeer"]
        case .outdatedChannelManager:
            return ["type": "outdatedChannelManager"]
        case .counterpartyCoopClosedUnfundedChannel:
            return ["type": "counterpartyCoopClosedUnfundedChannel"]
        case .fundingBatchClosure:
            return ["type": "fundingBatchClosure"]
        case .locallyCoopClosedUnfundedChannel:
            return ["type": "locallyCoopClosedUnfundedChannel"]
        case .htlCsTimedOut:
            return ["type": "htlCsTimedOut"]
        case .peerFeerateTooLow(let peerFeerate, let requiredFeerate):
            return ["type": "peerFeerateTooLow", "peerMessage": "Peer feerate \(peerFeerate) sat/kw too low, required \(requiredFeerate) sat/kw"]
        @unknown default:
            return ["type": "unknown"]
        }
    }

    private func serializeLightningBalance(_ balance: LightningBalance) -> [String: Any] {
        switch balance {
        case .claimableOnChannelClose(let channelId, let counterpartyNodeId, let amountSatoshis, let transactionFeeSatoshis, let outboundPaymentHtlcRoundedMsat, let outboundForwardedHtlcRoundedMsat, let inboundClaimingHtlcRoundedMsat, let inboundHtlcRoundedMsat):
            return [
                "type": "claimableOnChannelClose",
                "channelId": channelId,
                "counterpartyNodeId": counterpartyNodeId,
                "amountSatoshis": amountSatoshis,
                "transactionFeeSatoshis": transactionFeeSatoshis,
                "outboundPaymentHtlcRoundedMsat": outboundPaymentHtlcRoundedMsat,
                "outboundForwardedHtlcRoundedMsat": outboundForwardedHtlcRoundedMsat,
                "inboundClaimingHtlcRoundedMsat": inboundClaimingHtlcRoundedMsat,
                "inboundHtlcRoundedMsat": inboundHtlcRoundedMsat
            ]
        case .claimableAwaitingConfirmations(let channelId, let counterpartyNodeId, let amountSatoshis, let confirmationHeight, let source):
            var sourceStr: String
            switch source {
            case .holderForceClosed: sourceStr = "holderForceClosed"
            case .counterpartyForceClosed: sourceStr = "counterpartyForceClosed"
            case .coopClose: sourceStr = "coopClose"
            case .htlc: sourceStr = "htlc"
            }
            return [
                "type": "claimableAwaitingConfirmations",
                "channelId": channelId,
                "counterpartyNodeId": counterpartyNodeId,
                "amountSatoshis": amountSatoshis,
                "confirmationHeight": confirmationHeight,
                "source": sourceStr
            ]
        case .contentiousClaimable(let channelId, let counterpartyNodeId, let amountSatoshis, let timeoutHeight, let paymentHash, let paymentPreimage):
            return [
                "type": "contentiousClaimable",
                "channelId": channelId,
                "counterpartyNodeId": counterpartyNodeId,
                "amountSatoshis": amountSatoshis,
                "timeoutHeight": timeoutHeight,
                "paymentHash": paymentHash,
                "paymentPreimage": paymentPreimage
            ]
        case .maybeTimeoutClaimableHtlc(let channelId, let counterpartyNodeId, let amountSatoshis, let claimableHeight, let paymentHash, let outboundPayment):
            return [
                "type": "maybeTimeoutClaimableHtlc",
                "channelId": channelId,
                "counterpartyNodeId": counterpartyNodeId,
                "amountSatoshis": amountSatoshis,
                "claimableHeight": claimableHeight,
                "paymentHash": paymentHash,
                "outboundPayment": outboundPayment
            ]
        case .maybePreimageClaimableHtlc(let channelId, let counterpartyNodeId, let amountSatoshis, let expiryHeight, let paymentHash):
            return [
                "type": "maybePreimageClaimableHtlc",
                "channelId": channelId,
                "counterpartyNodeId": counterpartyNodeId,
                "amountSatoshis": amountSatoshis,
                "expiryHeight": expiryHeight,
                "paymentHash": paymentHash
            ]
        case .counterpartyRevokedOutputClaimable(let channelId, let counterpartyNodeId, let amountSatoshis):
            return [
                "type": "counterpartyRevokedOutputClaimable",
                "channelId": channelId,
                "counterpartyNodeId": counterpartyNodeId,
                "amountSatoshis": amountSatoshis
            ]
        }
    }

    private func serializePendingBalance(_ balance: PendingSweepBalance) -> [String: Any] {
        switch balance {
        case .pendingBroadcast(let channelId, let amountSatoshis):
            return [
                "type": "pendingBroadcast",
                "channelId": channelId as Any,
                "amountSatoshis": amountSatoshis
            ]
        case .broadcastAwaitingConfirmation(let channelId, let latestBroadcastHeight, let latestSpendingTxid, let amountSatoshis):
            return [
                "type": "broadcastAwaitingConfirmation",
                "channelId": channelId as Any,
                "latestBroadcastHeight": latestBroadcastHeight,
                "latestSpendingTxid": latestSpendingTxid,
                "amountSatoshis": amountSatoshis
            ]
        case .awaitingThresholdConfirmations(let channelId, let latestSpendingTxid, let confirmationHash, let confirmationHeight, let amountSatoshis):
            return [
                "type": "awaitingThresholdConfirmations",
                "channelId": channelId as Any,
                "latestSpendingTxid": latestSpendingTxid,
                "confirmationHash": confirmationHash,
                "confirmationHeight": confirmationHeight,
                "amountSatoshis": amountSatoshis
            ]
        }
    }

    private func serializePaymentKind(_ kind: PaymentKind) -> [String: Any] {
        switch kind {
        case .onchain(let txid, let status):
            var result: [String: Any] = [
                "type": "onchain",
                "txid": txid,
                "status": serializeConfirmationStatus(status)
            ]
            if case .confirmed(_, let height, let timestamp) = status {
                result["confirmationHeight"] = height
                result["confirmationTimestamp"] = timestamp
            }
            return result
        case .bolt11(let hash, let preimage, let secret, let bolt11Invoice, let description):
            return [
                "type": "bolt11",
                "hash": hash,
                "preimage": preimage as Any,
                "secret": secret as Any,
                "bolt11Invoice": bolt11Invoice as Any,
                "description": description as Any
            ]
        case .bolt11Jit(let hash, let preimage, let secret, let counterpartySkimmedFeeMsat, let lspFeeLimits, let bolt11Invoice, let description):
            return [
                "type": "bolt11Jit",
                "hash": hash,
                "preimage": preimage as Any,
                "secret": secret as Any,
                "counterpartySkimmedFeeMsat": counterpartySkimmedFeeMsat as Any,
                "lspFeeLimits": [
                    "maxTotalOpeningFeeMsat": lspFeeLimits.maxTotalOpeningFeeMsat as Any,
                    "maxProportionalOpeningFeePpmMsat": lspFeeLimits.maxProportionalOpeningFeePpmMsat as Any
                ],
                "bolt11Invoice": bolt11Invoice as Any,
                "description": description as Any
            ]
        case .bolt12Offer(let hash, let preimage, let secret, let offerId, let payerNote, let quantity):
            return [
                "type": "bolt12Offer",
                "hash": hash as Any,
                "preimage": preimage as Any,
                "secret": secret as Any,
                "offerId": offerId,
                "payerNote": payerNote as Any,
                "quantity": quantity as Any
            ]
        case .bolt12Refund(let hash, let preimage, let secret, let payerNote, let quantity):
            return [
                "type": "bolt12Refund",
                "hash": hash as Any,
                "preimage": preimage as Any,
                "secret": secret as Any,
                "payerNote": payerNote as Any,
                "quantity": quantity as Any
            ]
        case .spontaneous(let hash, let preimage):
            return [
                "type": "spontaneous",
                "hash": hash,
                "preimage": preimage as Any
            ]
        }
    }

    private func serializeConfirmationStatus(_ status: ConfirmationStatus) -> String {
        switch status {
        case .confirmed:
            return "confirmed"
        case .unconfirmed:
            return "unconfirmed"
        @unknown default:
            return "unknown"
        }
    }

    private func serializePaymentDirection(_ direction: PaymentDirection) -> String {
        switch direction {
        case .inbound:
            return "inbound"
        case .outbound:
            return "outbound"
        }
    }

    private func serializePaymentStatus(_ status: PaymentStatus) -> String {
        switch status {
        case .pending:
            return "pending"
        case .succeeded:
            return "succeeded"
        case .failed:
            return "failed"
        }
    }

    // MARK: - LSPS1 Serialization Helpers

    private func serializeLsps1OrderStatus(_ status: Lsps1OrderStatus) -> [String: Any] {
        var result: [String: Any] = [
            // orderId is already a String (Lsps1OrderId is a typealias for String)
            "orderId": status.orderId,
            "orderParams": serializeLsps1OrderParams(status.orderParams),
            "paymentInfo": serializeLsps1PaymentInfo(status.paymentOptions)
        ]
        if let channelState = status.channelState {
            result["channelInfo"] = serializeLsps1ChannelInfo(channelState)
        }
        return result
    }

    private func serializeLsps1OrderParams(_ params: Lsps1OrderParams) -> [String: Any] {
        return [
            "lspBalanceSat": params.lspBalanceSat,
            "clientBalanceSat": params.clientBalanceSat,
            "requiredChannelConfirmations": params.requiredChannelConfirmations,
            "fundingConfirmsWithinBlocks": params.fundingConfirmsWithinBlocks,
            "channelExpiryBlocks": params.channelExpiryBlocks,
            "token": params.token as Any,
            "announceChannel": params.announceChannel
        ]
    }

    private func serializeLsps1PaymentInfo(_ info: Lsps1PaymentInfo) -> [String: Any] {
        var result: [String: Any] = [:]
        if let bolt11 = info.bolt11 {
            result["bolt11Invoice"] = serializeLsps1Bolt11PaymentInfo(bolt11)
            // Set overall state from bolt11 if available
            result["state"] = serializeLsps1PaymentState(bolt11.state)
            result["feeTotalSat"] = bolt11.feeTotalSat
            result["orderTotalSat"] = bolt11.orderTotalSat
        }
        if let onchain = info.onchain {
            result["onchainPayment"] = serializeLsps1OnchainPaymentInfo(onchain)
            // If no bolt11, use onchain state
            if info.bolt11 == nil {
                result["state"] = serializeLsps1PaymentState(onchain.state)
                result["feeTotalSat"] = onchain.feeTotalSat
                result["orderTotalSat"] = onchain.orderTotalSat
            }
        }
        return result
    }

    private func serializeLsps1Bolt11PaymentInfo(_ info: Lsps1Bolt11PaymentInfo) -> [String: Any] {
        return [
            "state": serializeLsps1PaymentState(info.state),
            // expiresAt is a String (LspsDateTime is a typealias for String)
            "expiresAt": info.expiresAt,
            "feeTotalSat": info.feeTotalSat,
            "orderTotalSat": info.orderTotalSat,
            // Bolt11Invoice has CustomStringConvertible, use .description
            "invoice": info.invoice.description
        ]
    }

    private func serializeLsps1OnchainPaymentInfo(_ info: Lsps1OnchainPaymentInfo) -> [String: Any] {
        return [
            "state": serializeLsps1PaymentState(info.state),
            // expiresAt is a String (LspsDateTime is a typealias for String)
            "expiresAt": info.expiresAt,
            "feeTotalSat": info.feeTotalSat,
            "orderTotalSat": info.orderTotalSat,
            // address is a String (Address is a typealias for String)
            "address": info.address,
            "minOnchainPaymentConfirmations": info.minOnchainPaymentConfirmations as Any,
            // FeeRate uses toSatPerKwu() method
            "minFeeFor0conf": info.minFeeFor0conf.toSatPerKwu(),
            "refundOnchainAddress": info.refundOnchainAddress as Any
        ]
    }

    private func serializeLsps1ChannelInfo(_ info: Lsps1ChannelInfo) -> [String: Any] {
        return [
            // fundedAt and expiresAt are Strings (LspsDateTime is a typealias)
            "fundedAt": info.fundedAt,
            // fundingOutpoint is an OutPoint struct with txid and vout
            "fundingTxid": info.fundingOutpoint.txid,
            "fundingTxVout": info.fundingOutpoint.vout,
            "expiresAt": info.expiresAt
        ]
    }

    private func serializeLsps1PaymentState(_ state: Lsps1PaymentState) -> String {
        switch state {
        case .expectPayment:
            return "Expect Payment"
        case .hold:
            return "Hold"
        case .paid:
            return "Paid"
        case .refunded:
            return "Refunded"
        @unknown default:
            return "Unknown"
        }
    }

    // MARK: - LSPS7 Serialization Helpers

    private func serializeLsps7OrderResponse(_ response: Lsps7OrderResponse) -> [String: Any] {
        let result: [String: Any] = [
            "orderId": response.orderId,
            "orderState": serializeLsps7OrderState(response.orderState),
            "channelExtensionExpiryBlocks": response.channelExtensionExpiryBlocks,
            "newChannelExpiryBlock": response.newChannelExpiryBlock,
            "paymentInfo": serializeLsps1PaymentInfo(response.payment),
            "channel": serializeLsps7ExtendableChannel(response.channel)
        ]
        return result
    }

    private func serializeLsps7ExtendableChannel(_ channel: Lsps7ExtendableChannel) -> [String: Any] {
        var result: [String: Any] = [
            "shortChannelId": channel.shortChannelId,
            "maxChannelExtensionExpiryBlocks": channel.maxChannelExtensionExpiryBlocks,
            "expirationBlock": channel.expirationBlock
        ]
        if let originalOrder = channel.originalOrder {
            result["originalOrder"] = [
                "id": originalOrder.id,
                "service": originalOrder.service
            ]
        }
        if let extensionOrderIds = channel.extensionOrderIds {
            result["extensionOrderIds"] = extensionOrderIds
        }
        return result
    }

    // MARK: - Log File Methods

    @objc(tailLdkNodeLog:resolver:rejecter:)
    func tailLdkNodeLog(_ numLines: NSNumber,
                         resolver resolve: @escaping RCTPromiseResolveBlock,
                         rejecter reject: @escaping RCTPromiseRejectBlock) {
        let logPath = "\(self.storedStorageDirPath)/ldk_node.log"
        resolve(LogFileObserver.tailFile(path: logPath, numLines: numLines.intValue))
    }

    @objc(observeLdkNodeLogFile:rejecter:)
    func observeLdkNodeLogFile(_ resolve: @escaping RCTPromiseResolveBlock,
                                rejecter reject: @escaping RCTPromiseRejectBlock) {
        if logFileObserver != nil {
            resolve(true)
            return
        }
        let logPath = "\(self.storedStorageDirPath)/ldk_node.log"
        logFileObserver = LogFileObserver(filePath: logPath) { [weak self] data in
            self?.sendEvent(withName: "ldklog", body: data)
        }
        logFileObserver?.startObserving()
        resolve(true)
    }

    private func serializeLsps7OrderState(_ state: Lsps7OrderState) -> String {
        switch state {
        case .created:
            return "CREATED"
        case .completed:
            return "COMPLETED"
        case .failed:
            return "FAILED"
        }
    }
}
