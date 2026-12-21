package app.zeusln.zeus

import android.database.sqlite.SQLiteDatabase
import android.util.Log
import com.facebook.react.bridge.*
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.reactnativecommunity.asyncstorage.AsyncLocalStorageUtil
import com.reactnativecommunity.asyncstorage.ReactDatabaseSupplier
import kotlinx.coroutines.*
import kotlin.math.truncate

import org.lightningdevkit.ldknode.*

class LdkNodeModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {

    init {
        // Every LDK Node call goes through this module
        // TODO(#5916): remove with JnaStructWarmup
        JnaStructWarmup.await("LdkNodeModule")
    }

    private val moduleScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private var builder: Builder? = null
    @Volatile private var node: Node? = null
    private val nodeLock = Any()
    // Dual-store build thread that outlived its timeout — still blocked in
    // the FFI call. A new build must not touch the same storage dir until
    // it finishes and cleans up after itself.
    @Volatile private var pendingDualBuildThread: Thread? = null
    // Advanced under nodeLock by stop() and by every buildNode(). A build
    // publishes its node only while the generation is still the one it
    // started with, so a build that was waiting on VSS when the wallet was
    // stopped or switched cannot install the old wallet's node afterwards.
    private var buildGeneration = 0L
    private var logFileObserver: LogFileObserver? = null

    // Stored config values for building with custom Config
    private var storedNetwork: Network = Network.BITCOIN
    private var storedStorageDirPath: String = ""
    private var storedListeningAddresses: List<SocketAddress>? = null
    private var storedTrustedPeers0conf: List<PublicKey> = emptyList()

    // Stored builder settings (not part of Config)
    private var storedEsploraServerUrl: String? = null
    private var storedElectrumServerUrl: String? = null
    private var storedP2mrWalletConfig: P2mrWalletConfig? = null
    private var storedPqP2pConfig: PqP2pConfig? = null
    private var storedRgsServerUrl: String? = null
    private var storedScorerUrl: String? = null
    private var storedLsps1NodeId: PublicKey? = null
    private var storedLsps1Address: SocketAddress? = null
    private var storedLsps1Token: String? = null
    private var storedLsps2NodeId: PublicKey? = null
    private var storedLsps2Address: SocketAddress? = null
    private var storedLsps2Token: String? = null
    private var storedLsps7NodeId: PublicKey? = null
    private var storedLsps7Address: SocketAddress? = null
    private var storedLsps7Token: String? = null

    // VSS (Versioned Storage Service) config
    private var storedVssUrl: String? = null
    private var storedVssStoreId: String? = null
    private var storedVssHeaders: Map<String, String> = emptyMap()
    private var storedVssBuildTimeoutSeconds: Long = 30
    private var storedVssFailOnError: Boolean = false

    override fun getName(): String {
        return "LdkNodeModule"
    }

    override fun onCatalystInstanceDestroy() {
        moduleScope.cancel()
        super.onCatalystInstanceDestroy()
    }

    private fun resetStoredConfig() {
        storedNetwork = Network.BITCOIN
        storedStorageDirPath = ""
        storedListeningAddresses = null
        storedTrustedPeers0conf = emptyList()
        storedEsploraServerUrl = null
        storedElectrumServerUrl = null
        storedP2mrWalletConfig = null
        storedPqP2pConfig = null
        storedRgsServerUrl = null
        storedScorerUrl = null
        storedLsps1NodeId = null
        storedLsps1Address = null
        storedLsps1Token = null
        storedLsps2NodeId = null
        storedLsps2Address = null
        storedLsps2Token = null
        storedLsps7NodeId = null
        storedLsps7Address = null
        storedLsps7Token = null
        storedVssUrl = null
        storedVssStoreId = null
        storedVssHeaders = emptyMap()
        storedVssBuildTimeoutSeconds = 30
        storedVssFailOnError = false
    }

    // Extract clean error message from NodeException or other exceptions
    private fun errorMessage(e: Exception): String {
        if (e is NodeException) {
            return e.message ?: e.toString()
        }
        return e.message ?: e.toString()
    }

    // Builder Methods

    @ReactMethod
    fun createBuilder(promise: Promise) {
        try {
            resetStoredConfig()
            builder = Builder()
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun setNetwork(network: String, promise: Promise) {
        try {
            val builder = this.builder ?: throw Exception("Builder not initialized")
            val networkEnum = when (network.lowercase()) {
                "bitcoin", "mainnet" -> Network.BITCOIN
                "testnet" -> Network.TESTNET
                "signet" -> Network.SIGNET
                "regtest" -> Network.REGTEST
                else -> throw Exception("Unknown network: $network")
            }
            this.storedNetwork = networkEnum
            builder.setNetwork(networkEnum)
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun setStorageDirPath(path: String, promise: Promise) {
        try {
            val builder = this.builder ?: throw Exception("Builder not initialized")
            this.storedStorageDirPath = path
            builder.setStorageDirPath(path)
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun setEsploraServer(serverUrl: String, promise: Promise) {
        try {
            val builder = this.builder ?: throw Exception("Builder not initialized")
            this.storedEsploraServerUrl = serverUrl
            this.storedElectrumServerUrl = null
            builder.setChainSourceEsplora(serverUrl, createEsploraSyncConfig())
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun setElectrumServer(serverUrl: String, promise: Promise) {
        try {
            val builder = this.builder ?: throw Exception("Builder not initialized")
            this.storedElectrumServerUrl = serverUrl
            this.storedEsploraServerUrl = null
            builder.setChainSourceElectrum(serverUrl, createElectrumSyncConfig())
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun setP2mrWallet(
        descriptorPolicy: String,
        defaultSpendPath: String,
        shrincsTreeDepth: Int,
        registerFreshShrincsState: Boolean,
        promise: Promise
    ) {
        try {
            val builder = this.builder ?: throw Exception("Builder not initialized")
            if (shrincsTreeDepth < 1 || shrincsTreeDepth > 16) {
                throw Exception("Invalid SHRINCS tree depth: $shrincsTreeDepth")
            }
            val policyEnum = parseP2mrDescriptorPolicy(descriptorPolicy)
            val spendPathEnum = parseP2mrSpendPath(defaultSpendPath)
            val p2mrConfig = P2mrWalletConfig(
                descriptorPolicy = policyEnum,
                defaultSpendPath = spendPathEnum,
                shrincsTreeDepth = shrincsTreeDepth.toUByte(),
                registerFreshShrincsState = registerFreshShrincsState
            )
            this.storedP2mrWalletConfig = p2mrConfig
            builder.setP2mrWallet(p2mrConfig)
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    private fun parseP2mrDescriptorPolicy(policy: String): P2mrDescriptorPolicy {
        return when (policy.lowercase()) {
            "hybrid" -> P2mrDescriptorPolicy.HYBRID
            "triple_bagged", "triplebagged" -> P2mrDescriptorPolicy.TRIPLE_BAGGED
            "dual_leaf", "dualleaf" -> P2mrDescriptorPolicy.DUAL_LEAF
            "hashstone_three_leaf", "hashstonethreeleaf" -> P2mrDescriptorPolicy.HASHSTONE_THREE_LEAF
            "double_protection", "doubleprotection" -> P2mrDescriptorPolicy.DOUBLE_PROTECTION
            else -> throw Exception("Unknown P2MR descriptor policy: $policy")
        }
    }

    private fun parseP2mrSpendPath(spendPath: String): P2mrSpendPath {
        return when (spendPath.lowercase()) {
            "hybrid" -> P2mrSpendPath.HYBRID
            "triple_bagged", "triplebagged" -> P2mrSpendPath.TRIPLE_BAGGED
            "shrincs" -> P2mrSpendPath.SHRINCS
            "ecc" -> P2mrSpendPath.ECC
            "p521", "p-521" -> P2mrSpendPath.P521
            else -> throw Exception("Unknown P2MR spend path: $spendPath")
        }
    }

    @ReactMethod
    fun setPqP2pConfig(transportMode: String, onionMode: String, promise: Promise) {
        try {
            val builder = this.builder ?: throw Exception("Builder not initialized")
            val pqConfig = PqP2pConfig(
                transportMode = parsePqTransportMode(transportMode),
                onionMode = parsePqOnionMode(onionMode)
            )
            this.storedPqP2pConfig = pqConfig
            builder.setPqP2pConfig(pqConfig)
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    private fun parsePqTransportMode(mode: String): PqTransportMode {
        return when (mode.lowercase()) {
            "classical_only", "classicalonly", "classical" -> PqTransportMode.CLASSICAL_ONLY
            "pq_preferred_with_fallback", "pqpreferredwithfallback", "pq_preferred" -> PqTransportMode.PQ_PREFERRED_WITH_FALLBACK
            "pq_preferred_no_fallback", "pqpreferrednofallback" -> PqTransportMode.PQ_PREFERRED_NO_FALLBACK
            "pq_strict", "pqstrict" -> PqTransportMode.PQ_STRICT
            else -> throw Exception("Unknown PQ transport mode: $mode")
        }
    }

    private fun serializePqTransportMode(mode: PqTransportMode): String {
        return when (mode) {
            PqTransportMode.CLASSICAL_ONLY -> "classical_only"
            PqTransportMode.PQ_PREFERRED_WITH_FALLBACK -> "pq_preferred_with_fallback"
            PqTransportMode.PQ_PREFERRED_NO_FALLBACK -> "pq_preferred_no_fallback"
            PqTransportMode.PQ_STRICT -> "pq_strict"
        }
    }

    private fun parsePqOnionMode(mode: String): PqOnionMode {
        return when (mode.lowercase()) {
            "classical_only", "classicalonly", "classical" -> PqOnionMode.CLASSICAL_ONLY
            "pq_preferred", "pqpreferred" -> PqOnionMode.PQ_PREFERRED
            "pq_strict", "pqstrict" -> PqOnionMode.PQ_STRICT
            else -> throw Exception("Unknown PQ onion mode: $mode")
        }
    }

    private fun serializePqOnionMode(mode: PqOnionMode): String {
        return when (mode) {
            PqOnionMode.CLASSICAL_ONLY -> "classical_only"
            PqOnionMode.PQ_PREFERRED -> "pq_preferred"
            PqOnionMode.PQ_STRICT -> "pq_strict"
        }
    }

    private fun serializeChannelCryptoType(cryptoType: ChannelCryptoType): String {
        return when (cryptoType) {
            ChannelCryptoType.P2WSH -> "p2wsh"
            ChannelCryptoType.P2TR -> "p2tr"
            ChannelCryptoType.P2MR_HYBRID -> "p2mr_hybrid"
            ChannelCryptoType.P2MR_MUSIG2 -> "p2mr_musig2"
            ChannelCryptoType.P2MR_SHRINCS -> "p2mr_shrincs"
            ChannelCryptoType.P2MR_TRIPLE_BAGGED -> "p2mr_triple_bagged"
            ChannelCryptoType.P2MR_P521_SHRINCS -> "p2mr_p521_shrincs"
            ChannelCryptoType.P2MR_ECC_P521 -> "p2mr_ecc_p521"
            ChannelCryptoType.P2MR_P521 -> "p2mr_p521"
            ChannelCryptoType.P2MR_HASHSTONE_TREE -> "p2mr_hashstone_tree"
        }
    }

    private fun bytesToHex(bytes: ByteArray): String {
        return bytes.joinToString("") { "%02x".format(it) }
    }

    private fun hexToBytes(hex: String): ByteArray {
        val trimmed = hex.trim()
        if (trimmed.isEmpty() || trimmed.length % 2 != 0) {
            throw Exception("Invalid hex string")
        }
        val out = ByteArray(trimmed.length / 2)
        for (i in out.indices) {
            val idx = i * 2
            val byteVal = trimmed.substring(idx, idx + 2).toIntOrNull(16)
                ?: throw Exception("Invalid hex string")
            out[i] = byteVal.toByte()
        }
        return out
    }

    private fun parseChannelCryptoType(cryptoType: String): ChannelCryptoType {
        return when (cryptoType.lowercase()) {
            "p2wsh" -> ChannelCryptoType.P2WSH
            "p2tr" -> ChannelCryptoType.P2TR
            "p2mr_hybrid", "p2mrhybrid" -> ChannelCryptoType.P2MR_HYBRID
            "p2mr_musig2", "p2mrmusig2" -> ChannelCryptoType.P2MR_MUSIG2
            "p2mr_shrincs", "p2mrshrincs" -> ChannelCryptoType.P2MR_SHRINCS
            "p2mr_triple_bagged", "p2mrtriplebagged" -> ChannelCryptoType.P2MR_TRIPLE_BAGGED
            "p2mr_p521_shrincs", "p2mrp521shrincs" -> ChannelCryptoType.P2MR_P521_SHRINCS
            "p2mr_ecc_p521", "p2mreccp521" -> ChannelCryptoType.P2MR_ECC_P521
            "p2mr_p521", "p2mrp521" -> ChannelCryptoType.P2MR_P521
            "p2mr_hashstone_tree", "p2mrhashstonetree", "p2mr_hashcover_tree", "p2mrhashcovertree" ->
                ChannelCryptoType.P2MR_HASHSTONE_TREE
            else -> throw Exception("Unknown channel crypto type: $cryptoType")
        }
    }

    private fun serializePqChannelLifecyclePhase(phase: PqChannelLifecyclePhase): String {
        return when (phase) {
            PqChannelLifecyclePhase.AWAITING_ACCEPT -> "awaiting_accept"
            PqChannelLifecyclePhase.AWAITING_FUNDING -> "awaiting_funding"
            PqChannelLifecyclePhase.AWAITING_READY -> "awaiting_ready"
            PqChannelLifecyclePhase.NORMAL -> "normal"
            PqChannelLifecyclePhase.CLOSED -> "closed"
        }
    }

    @ReactMethod
    fun setGossipSourceRgs(rgsServerUrl: String, promise: Promise) {
        try {
            val builder = this.builder ?: throw Exception("Builder not initialized")
            this.storedRgsServerUrl = rgsServerUrl
            builder.setGossipSourceRgs(rgsServerUrl)
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun setPathfindingScoresSource(url: String, promise: Promise) {
        try {
            val builder = this.builder ?: throw Exception("Builder not initialized")
            this.storedScorerUrl = url
            builder.setPathfindingScoresSource(url)
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun setGossipSourceP2p(promise: Promise) {
        try {
            val builder = this.builder ?: throw Exception("Builder not initialized")
            builder.setGossipSourceP2p()
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun setListeningAddresses(addresses: ReadableArray, promise: Promise) {
        try {
            val builder = this.builder ?: throw Exception("Builder not initialized")
            val addressList = mutableListOf<SocketAddress>()
            for (i in 0 until addresses.size()) {
                addresses.getString(i)?.let { addressList.add(it) }
            }
            this.storedListeningAddresses = addressList
            builder.setListeningAddresses(addressList)
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun setLiquiditySourceLsps1(nodeId: String, address: String, token: String?, promise: Promise) {
        try {
            val builder = this.builder ?: throw Exception("Builder not initialized")
            this.storedLsps1NodeId = nodeId
            this.storedLsps1Address = address
            this.storedLsps1Token = token
            builder.setLiquiditySourceLsps1(nodeId, address, token)
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun setLiquiditySourceLsps2(nodeId: String, address: String, token: String?, promise: Promise) {
        try {
            val builder = this.builder ?: throw Exception("Builder not initialized")
            this.storedLsps2NodeId = nodeId
            this.storedLsps2Address = address
            this.storedLsps2Token = token
            builder.setLiquiditySourceLsps2(nodeId, address, token)
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun setLiquiditySourceLsps7(nodeId: String, address: String, token: String?, promise: Promise) {
        try {
            this.builder ?: throw Exception("Builder not initialized")
            this.storedLsps7NodeId = nodeId
            this.storedLsps7Address = address
            this.storedLsps7Token = token
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun setTrustedPeers0conf(peers: ReadableArray, promise: Promise) {
        try {
            this.builder ?: throw Exception("Builder not initialized")
            val peerList = mutableListOf<PublicKey>()
            for (i in 0 until peers.size()) {
                peers.getString(i)?.let { peerList.add(it) }
            }
            this.storedTrustedPeers0conf = peerList
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun setVssServer(vssUrl: String, storeId: String, headers: ReadableMap?, promise: Promise) {
        try {
            this.builder ?: throw Exception("Builder not initialized")
            this.storedVssUrl = vssUrl
            this.storedVssStoreId = storeId
            if (headers != null) {
                val headerMap = mutableMapOf<String, String>()
                val iter = headers.keySetIterator()
                while (iter.hasNextKey()) {
                    val key = iter.nextKey()
                    headers.getString(key)?.let { headerMap[key] = it }
                }
                this.storedVssHeaders = headerMap
            } else {
                this.storedVssHeaders = emptyMap()
            }
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun setVssBuildTimeout(timeoutSeconds: Double, promise: Promise) {
        this.storedVssBuildTimeoutSeconds = timeoutSeconds.toLong()
        Log.d("LdkNodeModule", "VSS build timeout set to ${this.storedVssBuildTimeoutSeconds}s")
        promise.resolve(null)
    }

    @ReactMethod
    fun setVssFailOnError(enabled: Boolean, promise: Promise) {
        this.storedVssFailOnError = enabled
        Log.d("LdkNodeModule", "VSS fail-on-error set to $enabled")
        promise.resolve(null)
    }

    // Crypto Methods

    /**
     * Native PBKDF2-SHA512 for BIP39 seed derivation.
     * JS PBKDF2 takes ~3.4s; native javax.crypto does it in ~5ms.
     */
    @ReactMethod
    fun mnemonicToSeed(mnemonic: String, passphrase: String?, promise: Promise) {
        moduleScope.launch {
            try {
                val normalizedMnemonic = java.text.Normalizer.normalize(mnemonic, java.text.Normalizer.Form.NFKD)
                val normalizedSalt = java.text.Normalizer.normalize("mnemonic" + (passphrase ?: ""), java.text.Normalizer.Form.NFKD)

                val spec = javax.crypto.spec.PBEKeySpec(
                    normalizedMnemonic.toCharArray(),
                    normalizedSalt.toByteArray(Charsets.UTF_8),
                    2048,
                    512
                )
                val factory = javax.crypto.SecretKeyFactory.getInstance("PBKDF2WithHmacSHA512")
                val seed = factory.generateSecret(spec).encoded
                spec.clearPassword()

                val hexSeed = seed.joinToString("") { "%02x".format(it) }
                withContext(Dispatchers.Main) {
                    promise.resolve(hexSeed)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    // Mnemonic Methods

    @ReactMethod
    fun generateMnemonic(wordCount: Int, promise: Promise) {
        try {
            val wc = when (wordCount) {
                12 -> WordCount.WORDS12
                15 -> WordCount.WORDS15
                18 -> WordCount.WORDS18
                21 -> WordCount.WORDS21
                24 -> WordCount.WORDS24
                else -> WordCount.WORDS12
            }
            val mnemonic = generateEntropyMnemonic(wc)
            val result = Arguments.createMap().apply {
                putString("mnemonic", mnemonic.toString())
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    // Node Build Methods

    private fun isCurrentBuild(generation: Long): Boolean =
        synchronized(nodeLock) { generation == buildGeneration }

    // Drops a node built by a build that stop() or a newer buildNode()
    // superseded. The builder and stored config may already belong to the
    // next wallet, so this leaves them alone.
    private suspend fun rejectSupersededBuild(builtNode: Node?, promise: Promise) {
        Log.w("LdkNodeModule", "buildNode: superseded by stop() or a newer build, discarding its node")
        builtNode?.let { staleNode ->
            try { staleNode.stop() } catch (_: Exception) { /* never started */ }
            Thread {
                Thread.sleep(2000)
                staleNode.hashCode() // prevent GC before sleep finishes
            }.start()
        }
        withContext(Dispatchers.Main) {
            promise.reject("build_cancelled", "The node was stopped before its build finished")
        }
    }

    @ReactMethod
    fun buildNode(mnemonic: String, passphrase: String?, promise: Promise) {
        // Stop and release any existing node before building a new one.
        // Call stop() on this (non-Tokio) thread, then keep the reference
        // alive briefly so internal Tokio tasks can drop their Arc refs
        // before ours — preventing the Runtime-dropped-on-worker panic.
        val generation = synchronized(nodeLock) {
            this@LdkNodeModule.node?.let { existingNode ->
                this@LdkNodeModule.logFileObserver?.stopObserving()
                this@LdkNodeModule.logFileObserver = null
                this@LdkNodeModule.node = null
                try { existingNode.stop() } catch (_: Exception) { /* already released */ }
                val existingRef = existingNode // prevent lambda capture optimization
                Thread {
                    Thread.sleep(2000)
                    existingRef.hashCode() // prevent GC before sleep finishes
                }.start()
            }
            ++this@LdkNodeModule.buildGeneration
        }

        moduleScope.launch {
            try {
                this@LdkNodeModule.builder ?: throw Exception("Builder not initialized")

                // A previous dual-store build may still be blocked in the FFI
                // after its timeout was rejected. It stops its node and removes
                // the storage dir when it finishes — starting another build over
                // the same path before then would race that cleanup.
                this@LdkNodeModule.pendingDualBuildThread?.let { prev ->
                    if (prev.isAlive) {
                        Log.w("LdkNodeModule", "buildNode: waiting up to 10s for a previous dual-store build to finish")
                        prev.join(10_000)
                        if (prev.isAlive) {
                            withContext(Dispatchers.Main) {
                                promise.reject("build_in_progress", "A previous node build is still waiting on the VSS server. Please wait a moment and try again.")
                            }
                            return@launch
                        }
                    }
                    this@LdkNodeModule.pendingDualBuildThread = null
                }

                // Always create a Config with anchor channels enabled to ensure proper channel type negotiation
                // Create AnchorChannelsConfig (required for LSP zero-conf anchor channels)
                val anchorConfig = AnchorChannelsConfig(
                    trustedPeersNoReserve = this@LdkNodeModule.storedTrustedPeers0conf,
                    perChannelReserveSats = 25000UL
                )

                // Create a Config with anchorChannelsConfig always set
                val config = Config(
                    storageDirPath = this@LdkNodeModule.storedStorageDirPath,
                    network = this@LdkNodeModule.storedNetwork,
                    listeningAddresses = this@LdkNodeModule.storedListeningAddresses,
                    announcementAddresses = null,
                    nodeAlias = null,
                    trustedPeers0conf = this@LdkNodeModule.storedTrustedPeers0conf,
                    probingLiquidityLimitMultiplier = 3UL,
                    anchorChannelsConfig = anchorConfig,
                    routeParameters = null
                )

                val nodeEntropy = NodeEntropy.fromBip39Mnemonic(mnemonic, passphrase)
                val vssUrl = this@LdkNodeModule.storedVssUrl
                val vssStoreId = this@LdkNodeModule.storedVssStoreId
                // Read before the VSS wait: by the time it returns, a stop and
                // the next wallet's setup may have replaced the stored values
                val failHard = this@LdkNodeModule.storedVssFailOnError
                val storageDirPath = config.storageDirPath

                var builtNode: Node? = null
                var vssError: String? = null
                var vssBuildPending = false

                if (vssUrl != null && vssStoreId != null) {
                    try {
                        Log.d("LdkNodeModule", "Building node with dual store (VSS + local): $vssUrl")
                        val dualBuilder = Builder.fromConfig(config)
                        applyBuilderSettings(dualBuilder)

                        // Use a real thread + CountDownLatch since the native JNI call
                        // blocks and doesn't cooperate with coroutine cancellation
                        var dualNode: Node? = null
                        var dualBuildError: Exception? = null
                        val latch = java.util.concurrent.CountDownLatch(1)
                        // Whoever wins the CAS owns the result: the build thread on
                        // completion (caller uses it), or the caller on timeout (the
                        // thread is orphaned and must clean up after itself).
                        val resultClaimed = java.util.concurrent.atomic.AtomicBoolean(false)
                        val dualStoreStartMs = System.currentTimeMillis()

                        val dualThread = Thread {
                            val ffiStartMs = System.currentTimeMillis()
                            Log.d("LdkNodeModule", "[timing] FFI buildWithDualStore starting")
                            try {
                                dualNode = dualBuilder.buildWithDualStoreAndFixedHeaders(nodeEntropy, vssUrl, vssStoreId, this@LdkNodeModule.storedVssHeaders)
                                Log.d("LdkNodeModule", "[timing] FFI buildWithDualStore completed in ${System.currentTimeMillis() - ffiStartMs}ms")
                            } catch (e: Exception) {
                                Log.e("LdkNodeModule", "[timing] FFI buildWithDualStore failed in ${System.currentTimeMillis() - ffiStartMs}ms: ${e.message}")
                                dualBuildError = e
                            }
                            latch.countDown()

                            // If the caller claimed a timeout it has already rejected
                            // and moved on — this build is orphaned. Stop the node,
                            // and on the hard-fail (restore) path remove the storage
                            // dir it may have partially written so a retry starts
                            // clean. This runs here because only this thread knows
                            // when the blocking FFI call has actually finished.
                            if (!resultClaimed.compareAndSet(false, true)) {
                                val totalMs = System.currentTimeMillis() - dualStoreStartMs
                                Log.w("LdkNodeModule", "[timing] Cleaning up orphaned dual-store build after timeout (FFI actually finished in ${totalMs}ms)")
                                try { dualNode?.stop() } catch (_: Exception) {}
                                if (failHard) {
                                    try { java.io.File(storageDirPath).deleteRecursively() } catch (_: Exception) {}
                                }
                            }
                        }
                        dualThread.start()
                        this@LdkNodeModule.pendingDualBuildThread = dualThread

                        var completed = latch.await(this@LdkNodeModule.storedVssBuildTimeoutSeconds, java.util.concurrent.TimeUnit.SECONDS)
                        if (!completed && !resultClaimed.compareAndSet(false, true)) {
                            // The FFI finished in the instant between the await timing
                            // out and our claim — the thread won't clean up, so take
                            // the result after all.
                            completed = true
                        }
                        if (completed) {
                            this@LdkNodeModule.pendingDualBuildThread = null
                        }
                        if (!completed) {
                            vssBuildPending = true
                            val elapsedMs = System.currentTimeMillis() - dualStoreStartMs
                            vssError = "VSS server at $vssUrl did not respond within ${this@LdkNodeModule.storedVssBuildTimeoutSeconds}s"
                            Log.e("LdkNodeModule", "[timing] Dual store timed out at ${elapsedMs}ms — $vssError")
                        } else if (dualBuildError != null) {
                            throw dualBuildError!!
                        } else {
                            val elapsedMs = System.currentTimeMillis() - dualStoreStartMs
                            builtNode = dualNode
                            Log.d("LdkNodeModule", "[timing] Node built with dual store successfully in ${elapsedMs}ms")
                        }
                    } catch (e: Exception) {
                        vssError = "Dual store setup failed: ${e.message}"
                        Log.e("LdkNodeModule", "buildNode: $vssError", e)
                    }
                }

                // During restore-from-seed a silent local fallback would come up
                // as a fresh node with no channels — fail hard instead so the
                // caller can surface the error and retry
                if (vssError != null && failHard) {
                    if (isCurrentBuild(generation)) {
                        this@LdkNodeModule.builder = null
                    }
                    // A failed build can leave a partial local DB that would
                    // shadow VSS on retry. On a fast failure remove it now; on
                    // timeout the still-running build thread removes it once
                    // the FFI call returns.
                    if (!vssBuildPending) {
                        try { java.io.File(storageDirPath).deleteRecursively() } catch (_: Exception) {}
                    }
                    withContext(Dispatchers.Main) {
                        promise.reject("vss_error", vssError)
                    }
                    return@launch
                }

                // The local build runs under nodeLock so that stop() and the
                // next buildNode() wait for it instead of opening the same
                // storage dir while it is still running. A superseded build
                // skips it.
                val published = synchronized(nodeLock) {
                    val current = generation == this@LdkNodeModule.buildGeneration
                    if (current) {
                        // Fall back to local SQLite store if dual store failed or VSS was not configured
                        if (builtNode == null) {
                            if (vssError != null) {
                                Log.w("LdkNodeModule", "[timing] Falling back to local SQLite store")
                            }
                            val localStartMs = System.currentTimeMillis()
                            val localBuilder = Builder.fromConfig(config)
                            applyBuilderSettings(localBuilder)
                            builtNode = localBuilder.build(nodeEntropy)
                            Log.d("LdkNodeModule", "[timing] Local-only build completed in ${System.currentTimeMillis() - localStartMs}ms")
                        }
                        this@LdkNodeModule.node = builtNode
                        this@LdkNodeModule.builder = null // Builder is consumed
                    }
                    current
                }
                if (!published) {
                    rejectSupersededBuild(builtNode, promise)
                    return@launch
                }
                val result = Arguments.createMap()
                if (vssError != null) {
                    result.putString("vssError", vssError)
                }
                withContext(Dispatchers.Main) {
                    promise.resolve(result)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    private fun applyBuilderSettings(builder: Builder) {
        this.storedElectrumServerUrl?.let {
            Log.d("LdkNodeModule", "applyBuilderSettings: Electrum server = $it")
            builder.setChainSourceElectrum(it, createElectrumSyncConfig())
        } ?: this.storedEsploraServerUrl?.let {
            Log.d("LdkNodeModule", "applyBuilderSettings: Esplora server = $it")
            builder.setChainSourceEsplora(it, createEsploraSyncConfig())
        }
        this.storedP2mrWalletConfig?.let {
            Log.d(
                "LdkNodeModule",
                "applyBuilderSettings: P2MR wallet enabled (depth=${it.shrincsTreeDepth}, registerFresh=${it.registerFreshShrincsState})"
            )
            builder.setP2mrWallet(it)
        }
        this.storedPqP2pConfig?.let {
            Log.d(
                "LdkNodeModule",
                "applyBuilderSettings: PQ P2P config enabled (transport=${serializePqTransportMode(it.transportMode)}, onion=${serializePqOnionMode(it.onionMode)})"
            )
            builder.setPqP2pConfig(it)
        }
        this.storedRgsServerUrl?.let {
            Log.d("LdkNodeModule", "applyBuilderSettings: RGS server = $it")
            builder.setGossipSourceRgs(it)
        }
        this.storedScorerUrl?.let {
            Log.d("LdkNodeModule", "applyBuilderSettings: Scorer URL = $it")
            builder.setPathfindingScoresSource(it)
        }
        this.storedLsps1NodeId?.let { nodeId ->
            this.storedLsps1Address?.let { address ->
                builder.setLiquiditySourceLsps1(nodeId, address, this.storedLsps1Token)
            }
        }
        this.storedLsps2NodeId?.let { nodeId ->
            this.storedLsps2Address?.let { address ->
                builder.setLiquiditySourceLsps2(nodeId, address, this.storedLsps2Token)
            }
        }
        this.storedLsps7NodeId?.let { nodeId ->
            this.storedLsps7Address?.let { address ->
                builder.setLiquiditySourceLsps7(nodeId, address, this.storedLsps7Token)
            }
        }

        // Enable filesystem logging
        if (this.storedStorageDirPath.isNotEmpty()) {
            Log.d("LdkNodeModule", "applyBuilderSettings: Enabling filesystem logger")
            builder.setFilesystemLogger("${this.storedStorageDirPath}/ldk_node.log", LogLevel.INFO)
        }
    }

    private fun createEsploraSyncConfig(): EsploraSyncConfig {
        return EsploraSyncConfig(
            backgroundSyncConfig = BackgroundSyncConfig(
                onchainWalletSyncIntervalSecs = 60UL,
                lightningWalletSyncIntervalSecs = 60UL,
                feeRateCacheUpdateIntervalSecs = 600UL
            )
        )
    }

    private fun createElectrumSyncConfig(): ElectrumSyncConfig {
        return ElectrumSyncConfig(
            backgroundSyncConfig = BackgroundSyncConfig(
                onchainWalletSyncIntervalSecs = 60UL,
                lightningWalletSyncIntervalSecs = 60UL,
                feeRateCacheUpdateIntervalSecs = 600UL
            )
        )
    }

    // Persistent Service Helpers

    private fun getPersistentServicesEnabled(): Boolean {
        try {
            val dbSupplier = ReactDatabaseSupplier.getInstance(reactApplicationContext)
            val db: SQLiteDatabase = dbSupplier.get()
            val value = AsyncLocalStorageUtil.getItemImpl(db, "persistentLdkNodeServicesEnabled")
            if (value != null) {
                return value == "true"
            }
        } catch (e: Exception) {
            Log.w("LdkNodeModule", "getPersistentServicesEnabled: ${e.message}")
        }
        return false
    }

    @ReactMethod
    fun setPersistentMode(enabled: Boolean, promise: Promise) {
        try {
            if (enabled) {
                if (node != null) {
                    LdkNodeService.startService(reactApplicationContext)
                }
            } else {
                LdkNodeService.stopService(reactApplicationContext)
            }
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    // Node Lifecycle Methods

    @ReactMethod
    fun start(promise: Promise) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                node.start()
                // Start foreground service if persistent mode is enabled
                if (getPersistentServicesEnabled()) {
                    LdkNodeService.startService(reactApplicationContext)
                }
                withContext(Dispatchers.Main) {
                    promise.resolve(null)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    @ReactMethod
    fun stop(promise: Promise) {
        val node = synchronized(nodeLock) {
            // Also cancels a build still in flight (see buildGeneration)
            this@LdkNodeModule.buildGeneration++
            val n = this@LdkNodeModule.node
            if (n != null) {
                this@LdkNodeModule.node = null
            }
            n
        }
        if (node == null) {
            promise.resolve(null)
            return
        }

        this@LdkNodeModule.logFileObserver?.stopObserving()
        this@LdkNodeModule.logFileObserver = null

        // Stop the foreground service
        LdkNodeService.stopService(reactApplicationContext)

        // Stop the node on a dedicated (non-Tokio) thread and resolve
        // after it completes. This ensures callers can safely delete wallet
        // files or start a new node after stop() resolves.
        // Keep the reference alive briefly after stop() so that internal
        // Tokio tasks can drop their Arc refs before ours — preventing the
        // Runtime-dropped-on-worker panic.
        val nodeRef = node
        Thread {
            try { nodeRef.stop() } catch (_: Exception) { /* may not have been started */ }
            // Resolve on main thread after stop completes
            reactApplicationContext.runOnUiQueueThread {
                promise.resolve(null)
            }
            // Hold the reference for 2s to let Tokio tasks finish cleanup
            Thread.sleep(2000)
            nodeRef.hashCode() // prevent GC from collecting before sleep finishes
        }.start()
    }

    @ReactMethod
    fun syncWallets(promise: Promise) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                node.syncWallets()
                withContext(Dispatchers.Main) {
                    promise.resolve(null)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    // Node Info Methods

    @ReactMethod
    fun nodeId(promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val nodeId = node.nodeId()
            val result = Arguments.createMap().apply {
                putString("nodeId", nodeId)
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun status(promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val status = node.status()
            val result = Arguments.createMap().apply {
                putBoolean("isRunning", status.isRunning)
                putDouble("currentBestBlock_height", status.currentBestBlock.height.toDouble())
                putString("currentBestBlock_hash", status.currentBestBlock.blockHash)
                status.latestLightningWalletSyncTimestamp?.let {
                    putDouble("latestLightningWalletSyncTimestamp", it.toDouble())
                }
                status.latestOnchainWalletSyncTimestamp?.let {
                    putDouble("latestOnchainWalletSyncTimestamp", it.toDouble())
                }
                status.latestFeeRateCacheUpdateTimestamp?.let {
                    putDouble("latestFeeRateCacheUpdateTimestamp", it.toDouble())
                }
                status.latestRgsSnapshotTimestamp?.let {
                    putDouble("latestRgsSnapshotTimestamp", it.toDouble())
                }
                status.latestNodeAnnouncementBroadcastTimestamp?.let {
                    putDouble("latestNodeAnnouncementBroadcastTimestamp", it.toDouble())
                }
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun listBalances(promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val balances = node.listBalances()
            val result = Arguments.createMap().apply {
                putDouble("totalOnchainBalanceSats", balances.totalOnchainBalanceSats.toLong().toDouble())
                putDouble("spendableOnchainBalanceSats", balances.spendableOnchainBalanceSats.toLong().toDouble())
                putDouble("totalAnchorChannelsReserveSats", balances.totalAnchorChannelsReserveSats.toLong().toDouble())
                putDouble("totalLightningBalanceSats", balances.totalLightningBalanceSats.toLong().toDouble())

                val lightningBalances = Arguments.createArray()
                for (balance in balances.lightningBalances) {
                    val balanceMap = Arguments.createMap()
                    when (balance) {
                        is LightningBalance.ClaimableOnChannelClose -> {
                            balanceMap.putString("type", "claimableOnChannelClose")
                            balanceMap.putString("channelId", balance.channelId)
                            balanceMap.putString("counterpartyNodeId", balance.counterpartyNodeId)
                            balanceMap.putDouble("amountSatoshis", balance.amountSatoshis.toLong().toDouble())
                            balanceMap.putDouble("transactionFeeSatoshis", balance.transactionFeeSatoshis.toLong().toDouble())
                            balanceMap.putDouble("outboundPaymentHtlcRoundedMsat", balance.outboundPaymentHtlcRoundedMsat.toLong().toDouble())
                            balanceMap.putDouble("outboundForwardedHtlcRoundedMsat", balance.outboundForwardedHtlcRoundedMsat.toLong().toDouble())
                            balanceMap.putDouble("inboundClaimingHtlcRoundedMsat", balance.inboundClaimingHtlcRoundedMsat.toLong().toDouble())
                            balanceMap.putDouble("inboundHtlcRoundedMsat", balance.inboundHtlcRoundedMsat.toLong().toDouble())
                        }
                        is LightningBalance.ClaimableAwaitingConfirmations -> {
                            balanceMap.putString("type", "claimableAwaitingConfirmations")
                            balanceMap.putString("channelId", balance.channelId)
                            balanceMap.putString("counterpartyNodeId", balance.counterpartyNodeId)
                            balanceMap.putDouble("amountSatoshis", balance.amountSatoshis.toLong().toDouble())
                            balanceMap.putDouble("confirmationHeight", balance.confirmationHeight.toDouble())
                            balanceMap.putString("source", when (balance.source) {
                                BalanceSource.HOLDER_FORCE_CLOSED -> "holderForceClosed"
                                BalanceSource.COUNTERPARTY_FORCE_CLOSED -> "counterpartyForceClosed"
                                BalanceSource.COOP_CLOSE -> "coopClose"
                                BalanceSource.HTLC -> "htlc"
                            })
                        }
                        is LightningBalance.ContentiousClaimable -> {
                            balanceMap.putString("type", "contentiousClaimable")
                            balanceMap.putString("channelId", balance.channelId)
                            balanceMap.putString("counterpartyNodeId", balance.counterpartyNodeId)
                            balanceMap.putDouble("amountSatoshis", balance.amountSatoshis.toLong().toDouble())
                            balanceMap.putDouble("timeoutHeight", balance.timeoutHeight.toDouble())
                            balanceMap.putString("paymentHash", balance.paymentHash)
                            balanceMap.putString("paymentPreimage", balance.paymentPreimage)
                        }
                        is LightningBalance.MaybeTimeoutClaimableHtlc -> {
                            balanceMap.putString("type", "maybeTimeoutClaimableHtlc")
                            balanceMap.putString("channelId", balance.channelId)
                            balanceMap.putString("counterpartyNodeId", balance.counterpartyNodeId)
                            balanceMap.putDouble("amountSatoshis", balance.amountSatoshis.toLong().toDouble())
                            balanceMap.putDouble("claimableHeight", balance.claimableHeight.toDouble())
                            balanceMap.putString("paymentHash", balance.paymentHash)
                            balanceMap.putBoolean("outboundPayment", balance.outboundPayment)
                        }
                        is LightningBalance.MaybePreimageClaimableHtlc -> {
                            balanceMap.putString("type", "maybePreimageClaimableHtlc")
                            balanceMap.putString("channelId", balance.channelId)
                            balanceMap.putString("counterpartyNodeId", balance.counterpartyNodeId)
                            balanceMap.putDouble("amountSatoshis", balance.amountSatoshis.toLong().toDouble())
                            balanceMap.putDouble("expiryHeight", balance.expiryHeight.toDouble())
                            balanceMap.putString("paymentHash", balance.paymentHash)
                        }
                        is LightningBalance.CounterpartyRevokedOutputClaimable -> {
                            balanceMap.putString("type", "counterpartyRevokedOutputClaimable")
                            balanceMap.putString("channelId", balance.channelId)
                            balanceMap.putString("counterpartyNodeId", balance.counterpartyNodeId)
                            balanceMap.putDouble("amountSatoshis", balance.amountSatoshis.toLong().toDouble())
                        }
                    }
                    lightningBalances.pushMap(balanceMap)
                }
                putArray("lightningBalances", lightningBalances)

                val pendingBalancesFromChannelClosures = Arguments.createArray()
                for (pending in balances.pendingBalancesFromChannelClosures) {
                    val pendingMap = Arguments.createMap()
                    when (pending) {
                        is PendingSweepBalance.PendingBroadcast -> {
                            pendingMap.putString("type", "pendingBroadcast")
                            pendingMap.putString("channelId", pending.channelId)
                            pendingMap.putDouble("amountSatoshis", pending.amountSatoshis.toLong().toDouble())
                        }
                        is PendingSweepBalance.BroadcastAwaitingConfirmation -> {
                            pendingMap.putString("type", "broadcastAwaitingConfirmation")
                            pendingMap.putString("channelId", pending.channelId)
                            pendingMap.putDouble("latestBroadcastHeight", pending.latestBroadcastHeight.toDouble())
                            pendingMap.putString("latestSpendingTxid", pending.latestSpendingTxid)
                            pendingMap.putDouble("amountSatoshis", pending.amountSatoshis.toLong().toDouble())
                        }
                        is PendingSweepBalance.AwaitingThresholdConfirmations -> {
                            pendingMap.putString("type", "awaitingThresholdConfirmations")
                            pendingMap.putString("channelId", pending.channelId)
                            pendingMap.putString("latestSpendingTxid", pending.latestSpendingTxid)
                            pendingMap.putString("confirmationHash", pending.confirmationHash)
                            pendingMap.putDouble("confirmationHeight", pending.confirmationHeight.toDouble())
                            pendingMap.putDouble("amountSatoshis", pending.amountSatoshis.toLong().toDouble())
                        }
                    }
                    pendingBalancesFromChannelClosures.pushMap(pendingMap)
                }
                putArray("pendingBalancesFromChannelClosures", pendingBalancesFromChannelClosures)
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun networkGraphInfo(promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val graph = node.networkGraph()
            val channelCount = graph.listChannels().size
            val nodeCount = graph.listNodes().size
            val result = Arguments.createMap().apply {
                putInt("channelCount", channelCount)
                putInt("nodeCount", nodeCount)
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun resetNetworkGraph(promise: Promise) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                node.resetNetworkGraph()
                withContext(Dispatchers.Main) {
                    promise.resolve(null)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    @ReactMethod
    fun updateRgsSnapshot(promise: Promise) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val timestamp = node.updateRgsSnapshot()
                val result = Arguments.createMap().apply {
                    putDouble("timestamp", timestamp.toLong().toDouble())
                }
                withContext(Dispatchers.Main) {
                    promise.resolve(result)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    // Recovery Methods

    @ReactMethod
    fun sweepRemoteClosedOutputs(sweepAddress: String, feeRateSatsPerVbyte: Double, sleepSeconds: Double, promise: Promise) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val txHex = node.sweepRemoteClosedOutputs(sweepAddress, toULongExact(feeRateSatsPerVbyte, "fee rate"), toULongExact(sleepSeconds, "sleep seconds"))
                val result = Arguments.createMap().apply {
                    putString("txHex", txHex)
                }
                withContext(Dispatchers.Main) {
                    promise.resolve(result)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    // Channel Methods

    @ReactMethod
    fun listChannels(promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val channels = node.listChannels()
            val result = Arguments.createArray()
            for (channel in channels) {
                val channelMap = Arguments.createMap().apply {
                    putString("channelId", channel.channelId)
                    putString("counterpartyNodeId", channel.counterpartyNodeId)
                    channel.fundingTxo?.let {
                        putString("fundingTxo_txid", it.txid)
                        putDouble("fundingTxo_vout", it.vout.toDouble())
                    }
                    putDouble("channelValueSats", channel.channelValueSats.toLong().toDouble())
                    channel.unspendablePunishmentReserve?.let {
                        putDouble("unspendablePunishmentReserve", it.toLong().toDouble())
                    }
                    putString("userChannelId", channel.userChannelId)
                    channel.feerateSatPer1000Weight?.let {
                        putDouble("feerateSatPer1000Weight", it.toDouble())
                    }
                    putDouble("outboundCapacityMsat", channel.outboundCapacityMsat.toLong().toDouble())
                    putDouble("inboundCapacityMsat", channel.inboundCapacityMsat.toLong().toDouble())
                    channel.confirmationsRequired?.let {
                        putDouble("confirmationsRequired", it.toDouble())
                    }
                    channel.confirmations?.let {
                        putDouble("confirmations", it.toDouble())
                    }
                    putBoolean("isOutbound", channel.isOutbound)
                    putBoolean("isChannelReady", channel.isChannelReady)
                    putBoolean("isUsable", channel.isUsable)
                    putBoolean("isAnnounced", channel.isAnnounced)
                    channel.cltvExpiryDelta?.let {
                        putDouble("cltvExpiryDelta", it.toDouble())
                    }
                    putDouble("counterpartyUnspendablePunishmentReserve", channel.counterpartyUnspendablePunishmentReserve.toLong().toDouble())
                    channel.counterpartyOutboundHtlcMinimumMsat?.let {
                        putDouble("counterpartyOutboundHtlcMinimumMsat", it.toLong().toDouble())
                    }
                    channel.counterpartyOutboundHtlcMaximumMsat?.let {
                        putDouble("counterpartyOutboundHtlcMaximumMsat", it.toLong().toDouble())
                    }
                    channel.counterpartyForwardingInfoFeeBaseMsat?.let {
                        putDouble("counterpartyForwardingInfoFeeBaseMsat", it.toDouble())
                    }
                    channel.counterpartyForwardingInfoFeeProportionalMillionths?.let {
                        putDouble("counterpartyForwardingInfoFeeProportionalMillionths", it.toDouble())
                    }
                    channel.counterpartyForwardingInfoCltvExpiryDelta?.let {
                        putDouble("counterpartyForwardingInfoCltvExpiryDelta", it.toDouble())
                    }
                    putDouble("nextOutboundHtlcLimitMsat", channel.nextOutboundHtlcLimitMsat.toLong().toDouble())
                    putDouble("nextOutboundHtlcMinimumMsat", channel.nextOutboundHtlcMinimumMsat.toLong().toDouble())
                    channel.forceCloseSpendDelay?.let {
                        putDouble("forceCloseSpendDelay", it.toDouble())
                    }
                    putDouble("inboundHtlcMinimumMsat", channel.inboundHtlcMinimumMsat.toLong().toDouble())
                    channel.inboundHtlcMaximumMsat?.let {
                        putDouble("inboundHtlcMaximumMsat", it.toLong().toDouble())
                    }
                    channel.shortChannelId?.let {
                        putString("shortChannelId", it.toLong().toString())
                    }
                    putString("channelCryptoType", serializeChannelCryptoType(channel.channelCryptoType))
                    putBoolean("isTruc", channel.isTruc)
                    putDouble("fundingGen", channel.fundingGen.toDouble())
                    channel.shrincsFundingRemaining?.let {
                        putDouble("shrincsFundingRemaining", it.toLong().toDouble())
                    }
                }
                result.pushMap(channelMap)
            }
            val response = Arguments.createMap().apply {
                putArray("channels", result)
            }
            promise.resolve(response)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun listClosedChannels(promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val closedChannels = node.listClosedChannels()
            val result = Arguments.createArray()
            for (channel in closedChannels) {
                val channelMap = Arguments.createMap().apply {
                    putString("channelId", channel.channelId)
                    putString("userChannelId", channel.userChannelId)
                    putDouble("closedAtTimestamp", channel.closedAtTimestamp.toLong().toDouble())
                    channel.counterpartyNodeId?.let {
                        putString("counterpartyNodeId", it)
                    }
                    channel.fundingTxo?.let {
                        putString("fundingTxo_txid", it.txid)
                        putDouble("fundingTxo_vout", it.vout.toDouble())
                    }
                    channel.channelCapacitySats?.let {
                        putDouble("channelCapacitySats", it.toLong().toDouble())
                    }
                    channel.lastLocalBalanceMsat?.let {
                        putDouble("lastLocalBalanceMsat", it.toLong().toDouble())
                    }
                    channel.closureReason?.let {
                        putMap("closureReason", serializeClosureReason(it))
                    }
                }
                result.pushMap(channelMap)
            }
            val response = Arguments.createMap().apply {
                putArray("channels", result)
            }
            promise.resolve(response)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun openChannel(nodeId: String, address: String, channelAmountSats: Double, pushToCounterpartyMsat: Double?, announceChannel: Boolean, promise: Promise) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val pushMsat = optionalPositiveULong(pushToCounterpartyMsat, "push amount")
                val userChannelId = if (announceChannel) {
                    node.openAnnouncedChannel(nodeId, address, toULongExact(channelAmountSats, "channel amount"), pushMsat, null)
                } else {
                    node.openChannel(nodeId, address, toULongExact(channelAmountSats, "channel amount"), pushMsat, null)
                }
                val result = Arguments.createMap().apply {
                    putString("userChannelId", userChannelId)
                }
                withContext(Dispatchers.Main) {
                    promise.resolve(result)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    @ReactMethod
    fun closeChannel(userChannelId: String, counterpartyNodeId: String, promise: Promise) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                node.closeChannel(userChannelId, counterpartyNodeId)
                withContext(Dispatchers.Main) {
                    promise.resolve(null)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    @ReactMethod
    fun forceCloseChannel(userChannelId: String, counterpartyNodeId: String, reason: String, promise: Promise) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                node.forceCloseChannel(userChannelId, counterpartyNodeId, reason.ifEmpty { null })
                withContext(Dispatchers.Main) {
                    promise.resolve(null)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    @ReactMethod
    fun listPqChannels(promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val channels = node.listPqChannels()
            val result = Arguments.createArray()
            for (channel in channels) {
                val channelMap = Arguments.createMap().apply {
                    putString("channelId", channel.channelId)
                    putString("counterpartyNodeId", channel.counterpartyNodeId)
                    putString("channelCryptoType", serializeChannelCryptoType(channel.channelCryptoType))
                    putString("phase", serializePqChannelLifecyclePhase(channel.phase))
                    putBoolean("isOpener", channel.isOpener)
                    putDouble("fundingSatoshis", channel.fundingSatoshis.toLong().toDouble())
                    channel.fundingOutpoint?.let {
                        putString("fundingTxo_txid", it.txid)
                        putDouble("fundingTxo_vout", it.vout.toDouble())
                    }
                    putDouble("localBalanceMsat", channel.localBalanceMsat.toLong().toDouble())
                    putDouble("remoteBalanceMsat", channel.remoteBalanceMsat.toLong().toDouble())
                    putDouble("activeHtlcs", channel.activeHtlcs.toDouble())
                    putDouble("fundingGen", channel.fundingGen.toDouble())
                    channel.shrincsFundingRemaining?.let {
                        putDouble("shrincsFundingRemaining", it.toLong().toDouble())
                    }
                }
                result.pushMap(channelMap)
            }
            val response = Arguments.createMap().apply {
                putArray("channels", result)
            }
            promise.resolve(response)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun openPqChannel(
        nodeId: String,
        fundingSatoshis: Double,
        pushMsat: Double,
        preferredType: String?,
        promise: Promise
    ) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val fundingSats = toULongExact(fundingSatoshis, "funding amount")
                val pushAmount = toULongExact(pushMsat, "push amount")
                val parsedType = if (!preferredType.isNullOrEmpty()) {
                    parseChannelCryptoType(preferredType)
                } else {
                    null
                }
                val channelId = node.openPqChannel(nodeId, fundingSats, pushAmount, parsedType)
                val result = Arguments.createMap().apply {
                    putString("channelId", channelId)
                }
                withContext(Dispatchers.Main) {
                    promise.resolve(result)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    @ReactMethod
    fun closePqChannel(
        channelId: String,
        destinationAddress: String,
        feeSatoshis: Double,
        useEmergencyShrincs: Boolean,
        promise: Promise
    ) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val feeSats = toULongExact(feeSatoshis, "fee amount")
                node.closePqChannel(channelId, destinationAddress, feeSats, useEmergencyShrincs)
                withContext(Dispatchers.Main) {
                    promise.resolve(null)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    // On-chain Methods

    @ReactMethod
    fun newOnchainAddress(promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val onchain = node.onchainPayment()
            val address = onchain.newAddress()
            val result = Arguments.createMap().apply {
                putString("address", address)
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun newOnchainAddressWithType(addressType: String, promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val typeEnum = when (addressType.lowercase()) {
                "p2wpkh" -> OnchainAddressType.P2WPKH
                "p2mr" -> OnchainAddressType.P2MR
                "p2mr_triple_bagged", "p2mrtriplebagged" -> OnchainAddressType.P2MR_TRIPLE_BAGGED
                "p2mr_double_protection", "p2mrdoubleprotection" -> OnchainAddressType.P2MR_DOUBLE_PROTECTION
                "p2mr_lowest_fee", "p2mrlowestfee" -> OnchainAddressType.P2MR_LOWEST_FEE
                else -> throw Exception("Unknown on-chain address type: $addressType")
            }
            val address = node.onchainPayment().newAddressWithType(typeEnum)
            val result = Arguments.createMap().apply {
                putString("address", address)
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun p2mrSpendPath(promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val spendPath = node.onchainPayment().p2mrSpendPath()
            val result = Arguments.createMap().apply {
                when (spendPath) {
                    P2mrSpendPath.HYBRID -> putString("spendPath", "hybrid")
                    P2mrSpendPath.TRIPLE_BAGGED -> putString("spendPath", "triple_bagged")
                    P2mrSpendPath.SHRINCS -> putString("spendPath", "shrincs")
                    P2mrSpendPath.ECC -> putString("spendPath", "ecc")
                    P2mrSpendPath.P521 -> putString("spendPath", "p521")
                    null -> putNull("spendPath")
                }
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun pqP2pConfig(promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val cfg = node.pqP2pConfig()
            val result = Arguments.createMap().apply {
                putString("transportMode", serializePqTransportMode(cfg.transportMode))
                putString("onionMode", serializePqOnionMode(cfg.onionMode))
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun pqMlkemPubkey(promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val pk = node.pqMlkemPubkey()
            val result = Arguments.createMap().apply {
                if (pk != null) {
                    putString("publicKey", bytesToHex(pk))
                } else {
                    putNull("publicKey")
                }
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun pqNodeAnnouncementTlv(promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val tlv = node.pqNodeAnnouncementTlv()
            val result = Arguments.createMap().apply {
                if (tlv != null) {
                    putString("tlv", bytesToHex(tlv))
                } else {
                    putNull("tlv")
                }
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun pqGossipPubkey(promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val pk = node.pqGossipPubkey()
            val result = Arguments.createMap().apply {
                if (pk != null) {
                    putString("publicKey", bytesToHex(pk))
                } else {
                    putNull("publicKey")
                }
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun pqGossipNodeTlv(promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val tlv = node.pqGossipNodeTlv()
            val result = Arguments.createMap().apply {
                if (tlv != null) {
                    putString("tlv", bytesToHex(tlv))
                } else {
                    putNull("tlv")
                }
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun setP2mrSpendPath(spendPath: String, promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            node.onchainPayment().setP2mrSpendPath(parseP2mrSpendPath(spendPath))
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun shrincsPublicKey(promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val pk = node.onchainPayment().shrincsPublicKey()
            val result = Arguments.createMap().apply {
                if (pk != null) {
                    putString("publicKey", pk)
                } else {
                    putNull("publicKey")
                }
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun shrincsKeyState(promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val state = node.onchainPayment().shrincsKeyState()
            val result = Arguments.createMap().apply {
                when (state) {
                    is ShrincsKeyState.Stateful -> {
                        putString("state", "stateful")
                        putDouble("nextCounter", state.nextCounter.toDouble())
                        putDouble("remaining", state.remaining.toDouble())
                    }
                    is ShrincsKeyState.Stateless -> {
                        putString("state", "stateless")
                    }
                    is ShrincsKeyState.Exhausted -> {
                        putString("state", "exhausted")
                    }
                    null -> {
                        putNull("state")
                    }
                }
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun sendToOnchainAddress(address: String, amountSats: Double, promise: Promise) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val onchain = node.onchainPayment()
                val txid = onchain.sendToAddress(address, toULongExact(amountSats, "amount"), null)
                val result = Arguments.createMap().apply {
                    putString("txid", txid)
                }
                withContext(Dispatchers.Main) {
                    promise.resolve(result)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    @ReactMethod
    fun sendAllToOnchainAddress(address: String, retainReserve: Boolean, promise: Promise) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val onchain = node.onchainPayment()
                val txid = onchain.sendAllToAddress(address, retainReserve, null)
                val result = Arguments.createMap().apply {
                    putString("txid", txid)
                }
                withContext(Dispatchers.Main) {
                    promise.resolve(result)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    @ReactMethod
    fun listUtxos(promise: Promise) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val onchain = node.onchainPayment()
                val utxos = onchain.listUtxos()
                val utxoArray = Arguments.createArray()
                for (utxo in utxos) {
                    val utxoMap = Arguments.createMap().apply {
                        putString("txid", utxo.txid)
                        putInt("vout", utxo.vout.toInt())
                        putDouble("value_sats", utxo.valueSats.toLong().toDouble())
                        putString("address", utxo.address)
                        putBoolean("is_spent", utxo.isSpent)
                    }
                    utxoArray.pushMap(utxoMap)
                }
                val result = Arguments.createMap().apply {
                    putArray("utxos", utxoArray)
                }
                withContext(Dispatchers.Main) {
                    promise.resolve(result)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    private fun parseOutPoints(utxosArray: ReadableArray): List<OutPoint> {
        val outpoints = mutableListOf<OutPoint>()
        for (i in 0 until utxosArray.size()) {
            val dict = utxosArray.getMap(i)
            if (dict != null) {
                val txid = dict.getString("txid") ?: continue
                val vout = dict.getInt("vout").let { if (it >= 0) it.toUInt() else throw IllegalArgumentException("Invalid vout") }
                outpoints.add(OutPoint(txid = txid, vout = vout))
            }
        }
        return outpoints
    }

    @ReactMethod
    fun sendToOnchainAddressWithUtxos(address: String, amountSats: Double, utxos: ReadableArray, promise: Promise) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val onchain = node.onchainPayment()
                val outpoints = parseOutPoints(utxos)
                val txid = onchain.sendToAddressWithUtxos(address, toULongExact(amountSats, "amount"), outpoints, null)
                val result = Arguments.createMap().apply {
                    putString("txid", txid)
                }
                withContext(Dispatchers.Main) {
                    promise.resolve(result)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    @ReactMethod
    fun sendAllToOnchainAddressWithUtxos(address: String, retainReserve: Boolean, utxos: ReadableArray, promise: Promise) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val onchain = node.onchainPayment()
                val outpoints = parseOutPoints(utxos)
                val txid = onchain.sendAllToAddressWithUtxos(address, retainReserve, outpoints, null)
                val result = Arguments.createMap().apply {
                    putString("txid", txid)
                }
                withContext(Dispatchers.Main) {
                    promise.resolve(result)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    @ReactMethod
    fun openChannelFundMax(nodeId: String, address: String, pushToCounterpartyMsat: Double?, announceChannel: Boolean, utxos: ReadableArray?, promise: Promise) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val pushMsat = optionalPositiveULong(pushToCounterpartyMsat, "push amount")
                val outpoints = utxos?.let { parseOutPoints(it) }
                val userChannelId = if (announceChannel) {
                    node.openAnnouncedChannelFundMax(nodeId, address, pushMsat, null, outpoints)
                } else {
                    node.openChannelFundMax(nodeId, address, pushMsat, null, outpoints)
                }
                val result = Arguments.createMap().apply {
                    putString("userChannelId", userChannelId)
                }
                withContext(Dispatchers.Main) {
                    promise.resolve(result)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    @ReactMethod
    fun openChannelWithUtxos(nodeId: String, address: String, channelAmountSats: Double, pushToCounterpartyMsat: Double?, announceChannel: Boolean, utxos: ReadableArray, promise: Promise) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val pushMsat = optionalPositiveULong(pushToCounterpartyMsat, "push amount")
                val outpoints = parseOutPoints(utxos)
                val userChannelId = if (announceChannel) {
                    node.openAnnouncedChannelWithUtxos(nodeId, address, toULongExact(channelAmountSats, "channel amount"), pushMsat, null, outpoints)
                } else {
                    node.openChannelWithUtxos(nodeId, address, toULongExact(channelAmountSats, "channel amount"), pushMsat, null, outpoints)
                }
                val result = Arguments.createMap().apply {
                    putString("userChannelId", userChannelId)
                }
                withContext(Dispatchers.Main) {
                    promise.resolve(result)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    // BOLT11 Payment Methods

    @ReactMethod
    fun receiveBolt11(amountMsat: Double, description: String, expirySecs: Double, promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val bolt11 = node.bolt11Payment()
            val invoiceDescription = Bolt11InvoiceDescription.Direct(description)
            val invoice = bolt11.receive(toULongExact(amountMsat, "amount"), invoiceDescription, toUIntExact(expirySecs, "expiry"))
            val result = Arguments.createMap().apply { putString("invoice", invoice.toString()) }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun receiveVariableAmountBolt11(description: String, expirySecs: Double, promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val bolt11 = node.bolt11Payment()
            val invoiceDescription = Bolt11InvoiceDescription.Direct(description)
            val invoice = bolt11.receiveVariableAmount(invoiceDescription, toUIntExact(expirySecs, "expiry"))
            val result = Arguments.createMap().apply { putString("invoice", invoice.toString()) }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    // The invoice carries the hash of its description, not the text. The hash
    // is the hex SHA-256 that Bolt11InvoiceDescription.Hash expects.
    @ReactMethod
    fun receiveBolt11WithDescriptionHash(amountMsat: Double, descriptionHash: String, expirySecs: Double, promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val bolt11 = node.bolt11Payment()
            val invoiceDescription = Bolt11InvoiceDescription.Hash(descriptionHash)
            val invoice = bolt11.receive(toULongExact(amountMsat, "amount"), invoiceDescription, toUIntExact(expirySecs, "expiry"))
            val result = Arguments.createMap().apply { putString("invoice", invoice.toString()) }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun receiveVariableAmountBolt11WithDescriptionHash(descriptionHash: String, expirySecs: Double, promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val bolt11 = node.bolt11Payment()
            val invoiceDescription = Bolt11InvoiceDescription.Hash(descriptionHash)
            val invoice = bolt11.receiveVariableAmount(invoiceDescription, toUIntExact(expirySecs, "expiry"))
            val result = Arguments.createMap().apply { putString("invoice", invoice.toString()) }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    // Number Conversion Helpers

    // Double.toLong().toULong() and Double.toInt().toUInt() wrap a negative
    // value to a huge one and turn NaN into 0. Some of these values come from
    // outside the app (e.g. the amount and expiry of an NWC make_invoice
    // request), so round toward zero and return null when the value is NaN,
    // infinite, negative or too large for the type, like toUInt64 and
    // toUInt32 in LdkNodeModule.swift.
    private fun toULongOrNull(value: Double): ULong? {
        if (!value.isFinite()) return null
        val truncated = truncate(value)
        val twoPow63 = 9223372036854775808.0
        if (truncated < 0 || truncated >= 2 * twoPow63) return null
        return if (truncated < twoPow63) {
            truncated.toLong().toULong()
        } else {
            (truncated - twoPow63).toLong().toULong() + Long.MIN_VALUE.toULong()
        }
    }

    private fun toUIntOrNull(value: Double): UInt? {
        if (!value.isFinite()) return null
        val truncated = truncate(value)
        if (truncated < 0 || truncated > UInt.MAX_VALUE.toDouble()) return null
        return truncated.toLong().toUInt()
    }

    // These throw so the method's catch block rejects the promise with "Invalid <name>"
    private fun toULongExact(value: Double, name: String): ULong =
        toULongOrNull(value) ?: throw IllegalArgumentException("Invalid $name")

    private fun toUIntExact(value: Double, name: String): UInt =
        toUIntOrNull(value) ?: throw IllegalArgumentException("Invalid $name")

    // No timeout when the value is not positive or does not fit
    private fun optionalTimeoutSecs(value: Double): ULong? =
        if (value > 0) toULongOrNull(value) else null

    // Optional amount that is only set when positive, e.g. the push amount of a channel open
    private fun optionalPositiveULong(value: Double?, name: String): ULong? =
        value?.let { if (it > 0) toULongExact(it, name) else null }

    // Route Parameters Helper

    private fun buildRouteParameters(maxTotalRoutingFeeMsat: Double, maxPathCount: Double): RouteParametersConfig? {
        val hasFeeMsat = maxTotalRoutingFeeMsat >= 0
        val hasPathCount = maxPathCount >= 0
        if (!hasFeeMsat && !hasPathCount) return null
        // Both are upper limits, so one too large for its type becomes the largest
        return RouteParametersConfig(
            maxTotalRoutingFeeMsat = if (hasFeeMsat) (toULongOrNull(maxTotalRoutingFeeMsat) ?: ULong.MAX_VALUE) else null,
            maxTotalCltvExpiryDelta = 1008u,
            maxPathCount = if (hasPathCount) minOf(truncate(maxPathCount), UByte.MAX_VALUE.toDouble()).toInt().toUByte() else 10u,
            maxChannelSaturationPowerOfHalf = 2u
        )
    }

    @ReactMethod
    fun sendBolt11(invoice: String, maxTotalRoutingFeeMsat: Double, maxPathCount: Double, paymentTimeoutSecs: Double, promise: Promise) {
        val routeParams = buildRouteParameters(maxTotalRoutingFeeMsat, maxPathCount)
        val timeoutSecs = optionalTimeoutSecs(paymentTimeoutSecs)
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val bolt11 = node.bolt11Payment()
                val invoiceObj = Bolt11Invoice.fromStr(invoice)
                val paymentId = bolt11.send(invoiceObj, routeParams, timeoutSecs)
                val result = Arguments.createMap().apply {
                    putString("paymentId", paymentId)
                }
                withContext(Dispatchers.Main) {
                    promise.resolve(result)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    @ReactMethod
    fun sendBolt11UsingAmount(invoice: String, amountMsat: Double, maxTotalRoutingFeeMsat: Double, maxPathCount: Double, paymentTimeoutSecs: Double, promise: Promise) {
        val routeParams = buildRouteParameters(maxTotalRoutingFeeMsat, maxPathCount)
        val timeoutSecs = optionalTimeoutSecs(paymentTimeoutSecs)
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val bolt11 = node.bolt11Payment()
                val invoiceObj = Bolt11Invoice.fromStr(invoice)
                val paymentId = bolt11.sendUsingAmount(invoiceObj, toULongExact(amountMsat, "amount"), routeParams, timeoutSecs)
                val result = Arguments.createMap().apply {
                    putString("paymentId", paymentId)
                }
                withContext(Dispatchers.Main) {
                    promise.resolve(result)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    // Probe Methods

    @ReactMethod
    fun sendBolt11Probes(invoice: String, maxTotalRoutingFeeMsat: Double, maxPathCount: Double, promise: Promise) {
        val routeParams = buildRouteParameters(maxTotalRoutingFeeMsat, maxPathCount)
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val bolt11 = node.bolt11Payment()
                val invoiceObj = Bolt11Invoice.fromStr(invoice)
                bolt11.sendProbes(invoiceObj, routeParams)
                withContext(Dispatchers.Main) {
                    promise.resolve(null)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    @ReactMethod
    fun sendBolt11ProbesUsingAmount(invoice: String, amountMsat: Double, maxTotalRoutingFeeMsat: Double, maxPathCount: Double, promise: Promise) {
        val routeParams = buildRouteParameters(maxTotalRoutingFeeMsat, maxPathCount)
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val bolt11 = node.bolt11Payment()
                val invoiceObj = Bolt11Invoice.fromStr(invoice)
                bolt11.sendProbesUsingAmount(invoiceObj, toULongExact(amountMsat, "amount"), routeParams)
                withContext(Dispatchers.Main) {
                    promise.resolve(null)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    // Spontaneous Payment Methods

    @ReactMethod
    fun sendSpontaneousPayment(nodeId: String, amountMsat: Double, maxTotalRoutingFeeMsat: Double, maxPathCount: Double, paymentTimeoutSecs: Double, promise: Promise) {
        val routeParams = buildRouteParameters(maxTotalRoutingFeeMsat, maxPathCount)
        val timeoutSecs = optionalTimeoutSecs(paymentTimeoutSecs)
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val paymentId = node.spontaneousPayment().send(toULongExact(amountMsat, "amount"), nodeId, routeParams, timeoutSecs)
                val result = Arguments.createMap().apply {
                    putString("paymentId", paymentId)
                }
                withContext(Dispatchers.Main) {
                    promise.resolve(result)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    // BOLT12 Payment Methods

    @ReactMethod
    fun bolt12Receive(amountMsat: Double, description: String, expirySecs: Double, promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val bolt12 = node.bolt12Payment()
            val expiry = if (expirySecs > 0) toUIntExact(expirySecs, "expiry") else null
            val offer = bolt12.receive(toULongExact(amountMsat, "amount"), description, expiry, null)
            val result = Arguments.createMap().apply {
                putString("offer", offer.toString())
                putString("offerId", offer.id())
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun bolt12ReceiveVariableAmount(description: String, expirySecs: Double, promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val bolt12 = node.bolt12Payment()
            val expiry = if (expirySecs > 0) toUIntExact(expirySecs, "expiry") else null
            val offer = bolt12.receiveVariableAmount(description, expiry)
            val result = Arguments.createMap().apply {
                putString("offer", offer.toString())
                putString("offerId", offer.id())
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun bolt12Send(offerStr: String, payerNote: String?, maxTotalRoutingFeeMsat: Double, maxPathCount: Double, paymentTimeoutSecs: Double, promise: Promise) {
        val routeParams = buildRouteParameters(maxTotalRoutingFeeMsat, maxPathCount)
        val timeoutSecs = optionalTimeoutSecs(paymentTimeoutSecs)
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val bolt12 = node.bolt12Payment()
                val offer = Offer.fromStr(offerStr)
                val paymentId = bolt12.send(offer, null, payerNote, routeParams, timeoutSecs)
                val result = Arguments.createMap().apply {
                    putString("paymentId", paymentId)
                }
                withContext(Dispatchers.Main) {
                    promise.resolve(result)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    @ReactMethod
    fun bolt12SendUsingAmount(offerStr: String, amountMsat: Double, payerNote: String?, maxTotalRoutingFeeMsat: Double, maxPathCount: Double, paymentTimeoutSecs: Double, promise: Promise) {
        val routeParams = buildRouteParameters(maxTotalRoutingFeeMsat, maxPathCount)
        val timeoutSecs = optionalTimeoutSecs(paymentTimeoutSecs)
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val bolt12 = node.bolt12Payment()
                val offer = Offer.fromStr(offerStr)
                val paymentId = bolt12.sendUsingAmount(offer, toULongExact(amountMsat, "amount"), null, payerNote, routeParams, timeoutSecs)
                val result = Arguments.createMap().apply {
                    putString("paymentId", paymentId)
                }
                withContext(Dispatchers.Main) {
                    promise.resolve(result)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    @ReactMethod
    fun bolt12InitiateRefund(amountMsat: Double, expirySecs: Double, maxTotalRoutingFeeMsat: Double, maxPathCount: Double, paymentTimeoutSecs: Double, promise: Promise) {
        val routeParams = buildRouteParameters(maxTotalRoutingFeeMsat, maxPathCount)
        val timeoutSecs = optionalTimeoutSecs(paymentTimeoutSecs)
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val bolt12 = node.bolt12Payment()
            val refund = bolt12.initiateRefund(toULongExact(amountMsat, "amount"), toUIntExact(expirySecs, "expiry"), null, null, routeParams, timeoutSecs)
            val result = Arguments.createMap().apply { putString("refund", refund.toString()) }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun bolt12RequestRefundPayment(refundStr: String, promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val bolt12 = node.bolt12Payment()
            val refund = Refund.fromStr(refundStr)
            val invoice = bolt12.requestRefundPayment(refund)
            // ldk-node stores the refund payment under the invoice's payment
            // hash, so JS can wait for this payment by that id.
            val result = Arguments.createMap().apply {
                putString("invoice", invoice.toString())
                putString("paymentHash", invoice.paymentHash())
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun bolt12DecodeOffer(offerStr: String, promise: Promise) {
        // Pure decode via Offer.fromStr: no node required, no messages sent.
        // Feeds the offer review screen shown before an offer payment is
        // dispatched, so it must never itself initiate a payment.
        try {
            val offer = Offer.fromStr(offerStr)
            val result = Arguments.createMap().apply {
                putString("offerId", offer.id())
                offer.offerDescription()?.let { putString("description", it) }
                offer.issuer()?.let { putString("issuer", it) }
                offer.issuerSigningPubkey()?.let { putString("issuerSigningPubkey", it) }
                offer.absoluteExpirySeconds()?.let { putDouble("absoluteExpirySeconds", it.toLong().toDouble()) }
                putBoolean("isExpired", offer.isExpired())
                putBoolean("expectsQuantity", offer.expectsQuantity())
                when (val amount = offer.amount()) {
                    is OfferAmount.Bitcoin -> {
                        putString("amountType", "bitcoin")
                        putDouble("amountMsats", amount.amountMsats.toLong().toDouble())
                    }
                    is OfferAmount.Currency -> {
                        putString("amountType", "currency")
                        putString("iso4217Code", amount.iso4217Code)
                        putDouble("currencyAmount", amount.amount.toLong().toDouble())
                    }
                    null -> {}
                }
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    // Payment Methods

    @ReactMethod
    fun listPayments(promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val payments = node.listPayments()
            val result = Arguments.createArray()
            for (payment in payments) {
                val paymentMap = Arguments.createMap().apply {
                    putString("id", payment.id)
                    putMap("kind", serializePaymentKind(payment.kind))

                    payment.amountMsat?.let { putDouble("amountMsat", it.toLong().toDouble()) }
                    payment.feePaidMsat?.let { putDouble("feePaidMsat", it.toLong().toDouble()) }

                    when (payment.direction) {
                        PaymentDirection.INBOUND -> putString("direction", "inbound")
                        PaymentDirection.OUTBOUND -> putString("direction", "outbound")
                    }

                    when (payment.status) {
                        PaymentStatus.PENDING -> putString("status", "pending")
                        PaymentStatus.SUCCEEDED -> putString("status", "succeeded")
                        PaymentStatus.FAILED -> putString("status", "failed")
                    }

                    putDouble("latestUpdateTimestamp", payment.latestUpdateTimestamp.toLong().toDouble())
                }
                result.pushMap(paymentMap)
            }
            val response = Arguments.createMap().apply {
                putArray("payments", result)
            }
            promise.resolve(response)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    // Peer Methods

    @ReactMethod
    fun connect(nodeId: String, address: String, persist: Boolean, promise: Promise) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                node.connect(nodeId, address, persist)
                withContext(Dispatchers.Main) {
                    promise.resolve(null)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    @ReactMethod
    fun connectPq(nodeId: String, mlkemPubkeyHex: String, address: String, promise: Promise) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val mlkemEk = hexToBytes(mlkemPubkeyHex)
                node.connectPq(nodeId, mlkemEk, address)
                withContext(Dispatchers.Main) {
                    promise.resolve(null)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    @ReactMethod
    fun disconnect(nodeId: String, promise: Promise) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                node.disconnect(nodeId)
                withContext(Dispatchers.Main) {
                    promise.resolve(null)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    @ReactMethod
    fun listPeers(promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val peers = node.listPeers()
            val result = Arguments.createArray()
            for (peer in peers) {
                val peerMap = Arguments.createMap().apply {
                    putString("nodeId", peer.nodeId)
                    putString("address", peer.address)
                    putBoolean("isConnected", peer.isConnected)
                }
                result.pushMap(peerMap)
            }
            val response = Arguments.createMap().apply {
                putArray("peers", result)
            }
            promise.resolve(response)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun peerUsesPqTransport(nodeId: String, promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val usesPq = node.peerUsesPqTransport(nodeId)
            val result = Arguments.createMap().apply {
                if (usesPq != null) {
                    putBoolean("usesPq", usesPq)
                } else {
                    putNull("usesPq")
                }
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    // Event Methods

    @ReactMethod
    fun nextEvent(promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val event = node.nextEvent()
            val response = Arguments.createMap()
            if (event == null) {
                response.putNull("event")
            } else {
                response.putMap("event", eventToMap(event))
            }
            promise.resolve(response)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun eventHandled(promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            node.eventHandled()
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    private fun serializePaymentKind(kind: PaymentKind): WritableMap {
        return Arguments.createMap().apply {
            when (kind) {
                is PaymentKind.Onchain -> {
                    putString("type", "onchain")
                    putString("txid", kind.txid)
                    putString("status", when (kind.status) {
                        is ConfirmationStatus.Confirmed -> "confirmed"
                        is ConfirmationStatus.Unconfirmed -> "unconfirmed"
                    })
                    if (kind.status is ConfirmationStatus.Confirmed) {
                        val confirmed = kind.status as ConfirmationStatus.Confirmed
                        putDouble("confirmationHeight", confirmed.height.toDouble())
                        putDouble("confirmationTimestamp", confirmed.timestamp.toLong().toDouble())
                    }
                }
                is PaymentKind.Bolt11 -> {
                    putString("type", "bolt11")
                    putString("hash", kind.hash)
                    kind.preimage?.let { putString("preimage", it) }
                    kind.secret?.let { putString("secret", it) }
                    kind.bolt11Invoice?.let { putString("bolt11Invoice", it) }
                    kind.description?.let { putString("description", it) }
                }
                is PaymentKind.Bolt11Jit -> {
                    putString("type", "bolt11Jit")
                    putString("hash", kind.hash)
                    kind.preimage?.let { putString("preimage", it) }
                    kind.secret?.let { putString("secret", it) }
                    kind.counterpartySkimmedFeeMsat?.let { putDouble("counterpartySkimmedFeeMsat", it.toLong().toDouble()) }
                    kind.lspFeeLimits?.let {
                        val limitsMap = Arguments.createMap().apply {
                            it.maxTotalOpeningFeeMsat?.let { v -> putDouble("maxTotalOpeningFeeMsat", v.toLong().toDouble()) }
                            it.maxProportionalOpeningFeePpmMsat?.let { v -> putDouble("maxProportionalOpeningFeePpmMsat", v.toLong().toDouble()) }
                        }
                        putMap("lspFeeLimits", limitsMap)
                    }
                    kind.bolt11Invoice?.let { putString("bolt11Invoice", it) }
                    kind.description?.let { putString("description", it) }
                }
                is PaymentKind.Bolt12Offer -> {
                    putString("type", "bolt12Offer")
                    kind.hash?.let { putString("hash", it) }
                    kind.preimage?.let { putString("preimage", it) }
                    kind.secret?.let { putString("secret", it) }
                    putString("offerId", kind.offerId)
                    kind.payerNote?.let { putString("payerNote", it) }
                    kind.quantity?.let { putDouble("quantity", it.toLong().toDouble()) }
                }
                is PaymentKind.Bolt12Refund -> {
                    putString("type", "bolt12Refund")
                    kind.hash?.let { putString("hash", it) }
                    kind.preimage?.let { putString("preimage", it) }
                    kind.secret?.let { putString("secret", it) }
                    kind.payerNote?.let { putString("payerNote", it) }
                    kind.quantity?.let { putDouble("quantity", it.toLong().toDouble()) }
                }
                is PaymentKind.Spontaneous -> {
                    putString("type", "spontaneous")
                    putString("hash", kind.hash)
                    kind.preimage?.let { putString("preimage", it) }
                }
            }
        }
    }

    private fun eventToMap(event: Event): WritableMap {
        val map = Arguments.createMap()
        when (event) {
            is Event.PaymentSuccessful -> {
                map.putString("type", "paymentSuccessful")
                map.putString("paymentId", event.paymentId)
                map.putString("paymentHash", event.paymentHash)
                event.paymentPreimage?.let { map.putString("paymentPreimage", it) }
                event.feePaidMsat?.let { map.putDouble("feePaidMsat", it.toLong().toDouble()) }
            }
            is Event.PaymentFailed -> {
                map.putString("type", "paymentFailed")
                map.putString("paymentId", event.paymentId)
                map.putString("paymentHash", event.paymentHash)
                event.reason?.let { map.putString("reason", paymentFailureReasonToString(it)) }
            }
            is Event.PaymentReceived -> {
                map.putString("type", "paymentReceived")
                map.putString("paymentId", event.paymentId)
                map.putString("paymentHash", event.paymentHash)
                map.putDouble("amountMsat", event.amountMsat.toLong().toDouble())
            }
            is Event.PaymentClaimable -> {
                map.putString("type", "paymentClaimable")
                map.putString("paymentId", event.paymentId)
                map.putString("paymentHash", event.paymentHash)
                map.putDouble("claimableAmountMsat", event.claimableAmountMsat.toLong().toDouble())
                event.claimDeadline?.let { map.putDouble("claimDeadline", it.toDouble()) }
            }
            is Event.PaymentForwarded -> {
                map.putString("type", "paymentForwarded")
                map.putString("prevChannelId", event.prevChannelId)
                map.putString("nextChannelId", event.nextChannelId)
                event.prevUserChannelId?.let { map.putString("prevUserChannelId", it) }
                event.nextUserChannelId?.let { map.putString("nextUserChannelId", it) }
                event.prevNodeId?.let { map.putString("prevNodeId", it) }
                event.nextNodeId?.let { map.putString("nextNodeId", it) }
                event.totalFeeEarnedMsat?.let { map.putDouble("totalFeeEarnedMsat", it.toLong().toDouble()) }
                event.skimmedFeeMsat?.let { map.putDouble("skimmedFeeMsat", it.toLong().toDouble()) }
                map.putBoolean("claimFromOnchainTx", event.claimFromOnchainTx)
                event.outboundAmountForwardedMsat?.let { map.putDouble("outboundAmountForwardedMsat", it.toLong().toDouble()) }
            }
            is Event.ChannelPending -> {
                map.putString("type", "channelPending")
                map.putString("channelId", event.channelId)
                map.putString("userChannelId", event.userChannelId)
                map.putString("formerTemporaryChannelId", event.formerTemporaryChannelId)
                map.putString("counterpartyNodeId", event.counterpartyNodeId)
                map.putString("fundingTxo_txid", event.fundingTxo.txid)
                map.putDouble("fundingTxo_vout", event.fundingTxo.vout.toDouble())
            }
            is Event.ChannelReady -> {
                map.putString("type", "channelReady")
                map.putString("channelId", event.channelId)
                map.putString("userChannelId", event.userChannelId)
                event.counterpartyNodeId?.let { map.putString("counterpartyNodeId", it) }
                event.fundingTxo?.let {
                    map.putString("fundingTxo_txid", it.txid)
                    map.putDouble("fundingTxo_vout", it.vout.toDouble())
                }
            }
            is Event.ChannelClosed -> {
                map.putString("type", "channelClosed")
                map.putString("channelId", event.channelId)
                map.putString("userChannelId", event.userChannelId)
                event.counterpartyNodeId?.let { map.putString("counterpartyNodeId", it) }
                event.reason?.let { map.putMap("reason", serializeClosureReason(it)) }
            }
            is Event.SplicePending -> {
                map.putString("type", "splicePending")
                map.putString("channelId", event.channelId)
                map.putString("userChannelId", event.userChannelId)
                map.putString("counterpartyNodeId", event.counterpartyNodeId)
                map.putString("newFundingTxo_txid", event.newFundingTxo.txid)
                map.putDouble("newFundingTxo_vout", event.newFundingTxo.vout.toDouble())
            }
            is Event.SpliceFailed -> {
                map.putString("type", "spliceFailed")
                map.putString("channelId", event.channelId)
                map.putString("userChannelId", event.userChannelId)
                map.putString("counterpartyNodeId", event.counterpartyNodeId)
                event.abandonedFundingTxo?.let {
                    map.putString("abandonedFundingTxo_txid", it.txid)
                    map.putDouble("abandonedFundingTxo_vout", it.vout.toDouble())
                }
            }
        }
        return map
    }

    private fun paymentFailureReasonToString(reason: PaymentFailureReason): String {
        return when (reason) {
            PaymentFailureReason.RECIPIENT_REJECTED -> "recipientRejected"
            PaymentFailureReason.USER_ABANDONED -> "userAbandoned"
            PaymentFailureReason.RETRIES_EXHAUSTED -> "retriesExhausted"
            PaymentFailureReason.PAYMENT_EXPIRED -> "paymentExpired"
            PaymentFailureReason.ROUTE_NOT_FOUND -> "routeNotFound"
            PaymentFailureReason.UNEXPECTED_ERROR -> "unexpectedError"
            PaymentFailureReason.UNKNOWN_REQUIRED_FEATURES -> "unknownRequiredFeatures"
            PaymentFailureReason.INVOICE_REQUEST_EXPIRED -> "invoiceRequestExpired"
            PaymentFailureReason.INVOICE_REQUEST_REJECTED -> "invoiceRequestRejected"
            PaymentFailureReason.BLINDED_PATH_CREATION_FAILED -> "blindedPathCreationFailed"
        }
    }

    private fun serializeClosureReason(reason: ClosureReason): WritableMap {
        val map = Arguments.createMap()
        when (reason) {
            is ClosureReason.CounterpartyForceClosed -> {
                map.putString("type", "counterpartyForceClosed")
                map.putString("peerMessage", reason.peerMsg)
            }
            is ClosureReason.HolderForceClosed -> {
                map.putString("type", "holderForceClosed")
                map.putString("peerMessage", reason.message)
            }
            is ClosureReason.LegacyCooperativeClosure -> map.putString("type", "legacyCooperativeClosure")
            is ClosureReason.CounterpartyInitiatedCooperativeClosure -> map.putString("type", "counterpartyInitiatedCooperativeClosure")
            is ClosureReason.LocallyInitiatedCooperativeClosure -> map.putString("type", "locallyInitiatedCooperativeClosure")
            is ClosureReason.CommitmentTxConfirmed -> map.putString("type", "commitmentTxConfirmed")
            is ClosureReason.FundingTimedOut -> map.putString("type", "fundingTimedOut")
            is ClosureReason.ProcessingError -> {
                map.putString("type", "processingError")
                map.putString("peerMessage", reason.err)
            }
            is ClosureReason.DisconnectedPeer -> map.putString("type", "disconnectedPeer")
            is ClosureReason.OutdatedChannelManager -> map.putString("type", "outdatedChannelManager")
            is ClosureReason.CounterpartyCoopClosedUnfundedChannel -> map.putString("type", "counterpartyCoopClosedUnfundedChannel")
            is ClosureReason.LocallyCoopClosedUnfundedChannel -> map.putString("type", "locallyCoopClosedUnfundedChannel")
            is ClosureReason.FundingBatchClosure -> map.putString("type", "fundingBatchClosure")
            is ClosureReason.HtlCsTimedOut -> map.putString("type", "htlcsTimedOut")
            is ClosureReason.PeerFeerateTooLow -> {
                map.putString("type", "peerFeerateTooLow")
                map.putString("peerMessage", "Peer feerate ${reason.peerFeerateSatPerKw} sat/kw too low, required ${reason.requiredFeerateSatPerKw} sat/kw")
            }
        }
        return map
    }

    // LSPS1 Methods

    @ReactMethod
    fun lsps1RequestChannel(lspBalanceSat: Double, clientBalanceSat: Double, channelExpiryBlocks: Double, announceChannel: Boolean, promise: Promise) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val lsps1 = node.lsps1Liquidity()
                val response = lsps1.requestChannel(
                    toULongExact(lspBalanceSat, "balance"),
                    toULongExact(clientBalanceSat, "balance"),
                    toUIntExact(channelExpiryBlocks, "expiry"),
                    announceChannel
                )
                withContext(Dispatchers.Main) {
                    promise.resolve(lsps1OrderStatusToMap(response))
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    @ReactMethod
    fun lsps1CheckOrderStatus(orderId: String, promise: Promise) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val lsps1 = node.lsps1Liquidity()
                val response = lsps1.checkOrderStatus(orderId)
                withContext(Dispatchers.Main) {
                    promise.resolve(lsps1OrderStatusToMap(response))
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    private fun lsps1OrderStatusToMap(response: Lsps1OrderStatus): WritableMap {
        val map = Arguments.createMap()
        map.putString("orderId", response.orderId)
        map.putMap("orderParams", lsps1OrderParamsToMap(response.orderParams))
        map.putMap("paymentInfo", lsps1PaymentInfoToMap(response.paymentOptions))
        response.channelState?.let { map.putMap("channelInfo", lsps1ChannelInfoToMap(it)) }
        return map
    }

    private fun lsps1OrderParamsToMap(params: Lsps1OrderParams): WritableMap {
        val map = Arguments.createMap()
        map.putDouble("lspBalanceSat", params.lspBalanceSat.toLong().toDouble())
        map.putDouble("clientBalanceSat", params.clientBalanceSat.toLong().toDouble())
        map.putDouble("requiredChannelConfirmations", params.requiredChannelConfirmations.toDouble())
        map.putDouble("fundingConfirmsWithinBlocks", params.fundingConfirmsWithinBlocks.toDouble())
        map.putDouble("channelExpiryBlocks", params.channelExpiryBlocks.toDouble())
        map.putString("token", params.token ?: "")
        map.putBoolean("announceChannel", params.announceChannel)
        return map
    }

    private fun lsps1PaymentInfoToMap(info: Lsps1PaymentInfo): WritableMap {
        val map = Arguments.createMap()

        info.bolt11?.let { bolt11 ->
            val bolt11Map = Arguments.createMap()
            bolt11Map.putString("state", lsps1PaymentStateToString(bolt11.state))
            bolt11Map.putString("expiresAt", bolt11.expiresAt)
            bolt11Map.putDouble("feeTotalSat", bolt11.feeTotalSat.toLong().toDouble())
            bolt11Map.putDouble("orderTotalSat", bolt11.orderTotalSat.toLong().toDouble())
            bolt11Map.putString("invoice", bolt11.invoice.toString())
            map.putMap("bolt11Invoice", bolt11Map)
            // Promote state/fees from bolt11
            map.putString("state", lsps1PaymentStateToString(bolt11.state))
            map.putDouble("feeTotalSat", bolt11.feeTotalSat.toLong().toDouble())
            map.putDouble("orderTotalSat", bolt11.orderTotalSat.toLong().toDouble())
        }

        info.onchain?.let { onchain ->
            val onchainMap = Arguments.createMap()
            onchainMap.putString("state", lsps1PaymentStateToString(onchain.state))
            onchainMap.putString("expiresAt", onchain.expiresAt)
            onchainMap.putDouble("feeTotalSat", onchain.feeTotalSat.toLong().toDouble())
            onchainMap.putDouble("orderTotalSat", onchain.orderTotalSat.toLong().toDouble())
            onchainMap.putString("address", onchain.address)
            onchain.minOnchainPaymentConfirmations?.let { onchainMap.putDouble("minOnchainPaymentConfirmations", it.toDouble()) }
            onchainMap.putDouble("minFeeFor0conf", onchain.minFeeFor0conf.toSatPerKwu().toDouble())
            onchain.refundOnchainAddress?.let { onchainMap.putString("refundOnchainAddress", it) }
            map.putMap("onchainPayment", onchainMap)
            // If no bolt11, use onchain state
            if (info.bolt11 == null) {
                map.putString("state", lsps1PaymentStateToString(onchain.state))
                map.putDouble("feeTotalSat", onchain.feeTotalSat.toLong().toDouble())
                map.putDouble("orderTotalSat", onchain.orderTotalSat.toLong().toDouble())
            }
        }

        return map
    }

    private fun lsps1ChannelInfoToMap(info: Lsps1ChannelInfo): WritableMap {
        val map = Arguments.createMap()
        map.putString("fundedAt", info.fundedAt)
        map.putString("fundingTxid", info.fundingOutpoint.txid)
        map.putDouble("fundingTxVout", info.fundingOutpoint.vout.toDouble())
        map.putString("expiresAt", info.expiresAt)
        return map
    }

    private fun lsps1PaymentStateToString(state: Lsps1PaymentState): String {
        return when (state) {
            Lsps1PaymentState.EXPECT_PAYMENT -> "Expect Payment"
            Lsps1PaymentState.HOLD -> "Hold"
            Lsps1PaymentState.PAID -> "Paid"
            Lsps1PaymentState.REFUNDED -> "Refunded"
            else -> "Unknown"
        }
    }

    // LSPS7 Methods

    @ReactMethod
    fun lsps7GetExtendableChannels(promise: Promise) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val lsps7 = node.lsps7Liquidity()
                val channels = lsps7.getExtendableChannels()
                val result = Arguments.createArray()
                for (channel in channels) {
                    result.pushMap(lsps7ExtendableChannelToMap(channel))
                }
                withContext(Dispatchers.Main) {
                    promise.resolve(result)
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    @ReactMethod
    fun lsps7CreateOrder(shortChannelId: String, channelExtensionExpiryBlocks: Double, token: String?, refundOnchainAddress: String?, promise: Promise) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val lsps7 = node.lsps7Liquidity()
                val response = lsps7.createOrder(
                    shortChannelId,
                    toUIntExact(channelExtensionExpiryBlocks, "expiry"),
                    token,
                    refundOnchainAddress
                )
                withContext(Dispatchers.Main) {
                    promise.resolve(lsps7OrderResponseToMap(response))
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    @ReactMethod
    fun lsps7CheckOrderStatus(orderId: String, promise: Promise) {
        moduleScope.launch {
            try {
                val node = this@LdkNodeModule.node ?: throw Exception("Node not initialized")
                val lsps7 = node.lsps7Liquidity()
                val response = lsps7.checkOrderStatus(orderId)
                withContext(Dispatchers.Main) {
                    promise.resolve(lsps7OrderResponseToMap(response))
                }
            } catch (e: Exception) {
                withContext(Dispatchers.Main) {
                    promise.reject("error", errorMessage(e))
                }
            }
        }
    }

    private fun lsps7OrderResponseToMap(response: Lsps7OrderResponse): WritableMap {
        val map = Arguments.createMap()
        map.putString("orderId", response.orderId.toString())
        map.putString("orderState", lsps7OrderStateToString(response.orderState))
        map.putDouble("channelExtensionExpiryBlocks", response.channelExtensionExpiryBlocks.toDouble())
        map.putDouble("newChannelExpiryBlock", response.newChannelExpiryBlock.toDouble())
        map.putMap("paymentInfo", lsps1PaymentInfoToMap(response.payment))
        map.putMap("channel", lsps7ExtendableChannelToMap(response.channel))
        return map
    }

    private fun lsps7ExtendableChannelToMap(channel: Lsps7ExtendableChannel): WritableMap {
        val map = Arguments.createMap()
        map.putString("shortChannelId", channel.shortChannelId)
        map.putDouble("maxChannelExtensionExpiryBlocks", channel.maxChannelExtensionExpiryBlocks.toDouble())
        map.putDouble("expirationBlock", channel.expirationBlock.toDouble())
        channel.originalOrder?.let { order ->
            val orderMap = Arguments.createMap()
            orderMap.putString("id", order.id)
            orderMap.putString("service", order.service)
            map.putMap("originalOrder", orderMap)
        }
        channel.extensionOrderIds?.let { ids ->
            val idsArray = Arguments.createArray()
            for (id in ids) {
                idsArray.pushString(id)
            }
            map.putArray("extensionOrderIds", idsArray)
        }
        return map
    }

    private fun lsps7OrderStateToString(state: Lsps7OrderState): String {
        return when (state) {
            Lsps7OrderState.CREATED -> "CREATED"
            Lsps7OrderState.COMPLETED -> "COMPLETED"
            Lsps7OrderState.FAILED -> "FAILED"
            else -> "UNKNOWN"
        }
    }

    // Message Signing Methods

    @ReactMethod
    fun signMessage(message: String, promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val messageBytes = message.toByteArray(Charsets.UTF_8).toList().map { it.toUByte() }
            val signature = node.signMessage(messageBytes)
            val result = Arguments.createMap().apply {
                putString("signature", signature)
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    @ReactMethod
    fun verifySignature(message: String, signature: String, publicKey: String, promise: Promise) {
        try {
            val node = this.node ?: throw Exception("Node not initialized")
            val messageBytes = message.toByteArray(Charsets.UTF_8).toList().map { it.toUByte() }
            val isValid = node.verifySignature(messageBytes, signature, publicKey)
            val result = Arguments.createMap().apply {
                putBoolean("valid", isValid)
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("error", errorMessage(e))
        }
    }

    // Log File Methods

    @ReactMethod
    fun tailLdkNodeLog(numLines: Int, promise: Promise) {
        val logPath = "${this.storedStorageDirPath}/ldk_node.log"
        promise.resolve(LogFileObserver.tailFile(logPath, numLines))
    }

    @ReactMethod
    fun observeLdkNodeLogFile(promise: Promise) {
        if (logFileObserver != null) {
            promise.resolve(true)
            return
        }
        val logPath = "${this.storedStorageDirPath}/ldk_node.log"
        logFileObserver = LogFileObserver(logPath) { line ->
            reactApplicationContext
                .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit("ldklog", line + "\n")
        }
        logFileObserver?.startObserving()
        promise.resolve(true)
    }
}
