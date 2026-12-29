package app.zeusln.zeus

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.net.InetSocketAddress
import java.net.Proxy
import java.security.cert.X509Certificate
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

/**
 * WebSocket transport routed through the local Tor SOCKS proxy started by
 * react-native-nitro-tor. React Native's own WebSocket module builds its
 * OkHttp client without a proxy, so it cannot honor the app's Tor setting.
 *
 * OkHttp hands SOCKS proxies an unresolved hostname (RouteSelector creates
 * InetSocketAddress.createUnresolved for Proxy.Type.SOCKS), so DNS
 * resolution happens inside Tor and .onion hosts work. TLS for wss URLs is
 * negotiated end-to-end through the tunnel. Clearnet hosts get standard
 * certificate validation, since an exit node can MITM. For .onion hosts any
 * certificate is accepted, as doTorRequest does for REST: the address itself
 * authenticates the node, and lnd's own certificate does not name it.
 */
class TorWebSocketModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private val sockets = ConcurrentHashMap<String, WebSocket>()
    private var client: OkHttpClient? = null
    private var clientSocksPort: Int = -1
    // accepts any certificate, so getClient only returns it for .onion hosts
    private var onionClient: OkHttpClient? = null

    // Set when React tears this module down (JS reload, in-app restart).
    // A new module instance serves the next JS runtime, but under the new
    // architecture this instance's emits still reach that runtime through
    // the shared ReactHost, where socket ids restart and can collide.
    @Volatile private var invalidated = false

    override fun getName(): String = "TorWebSocketModule"

    // OkHttp's HttpUrl.host is already lowercase
    private fun isOnionHost(host: String): Boolean = host.endsWith(".onion")

    @Synchronized
    private fun getClient(socksPort: Int, host: String): OkHttpClient {
        val base = getBaseClient(socksPort)
        if (!isOnionHost(host)) return base
        return onionClient ?: createOnionClient(base).also { onionClient = it }
    }

    private fun createOnionClient(base: OkHttpClient): OkHttpClient {
        val trustManager = object : X509TrustManager {
            override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {}
            override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {}
            override fun getAcceptedIssuers(): Array<X509Certificate> = arrayOf()
        }
        val sslContext = SSLContext.getInstance("TLS")
        sslContext.init(null, arrayOf(trustManager), null)
        return base.newBuilder()
            .sslSocketFactory(sslContext.socketFactory, trustManager)
            .hostnameVerifier(HostnameVerifier { host, _ -> isOnionHost(host) })
            .build()
    }

    private fun getBaseClient(socksPort: Int): OkHttpClient {
        val existing = client
        if (existing != null && clientSocksPort == socksPort) return existing
        val created = OkHttpClient.Builder()
            .proxy(
                Proxy(
                    Proxy.Type.SOCKS,
                    InetSocketAddress.createUnresolved("127.0.0.1", socksPort)
                )
            )
            .connectTimeout(60, TimeUnit.SECONDS)
            // streams stay open indefinitely
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .pingInterval(30, TimeUnit.SECONDS)
            // OkHttp follows a 3xx on the handshake and drops only the
            // Authorization header when the host changes, so the stream's
            // Grpc-Metadata-Macaroon header would go to whatever host the
            // node redirects to. Without redirects a 3xx fails the
            // handshake (onFailure), as MainApplication.kt does for React
            // Native's WebSocket and doTorRequest does for REST.
            .followRedirects(false)
            .followSslRedirects(false)
            .build()
        client = created
        clientSocksPort = socksPort
        onionClient = null
        return created
    }

    private fun emit(event: String, id: String, fill: (WritableMap) -> Unit = {}) {
        if (invalidated) return
        val map = Arguments.createMap()
        map.putString("id", id)
        fill(map)
        reactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit(event, map)
    }

    @ReactMethod
    fun connect(id: String, url: String, headers: ReadableMap, socksPort: Int) {
        if (invalidated) return
        val builder = Request.Builder().url(url)
        val iterator = headers.keySetIterator()
        while (iterator.hasNextKey()) {
            val key = iterator.nextKey()
            headers.getString(key)?.let { builder.addHeader(key, it) }
        }

        val request = builder.build()
        val socket = getClient(socksPort, request.url.host).newWebSocket(
            request,
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    emit("TorWebSocketOpen", id)
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    emit("TorWebSocketMessage", id) { it.putString("data", text) }
                }

                override fun onFailure(
                    webSocket: WebSocket,
                    t: Throwable,
                    response: Response?
                ) {
                    if (sockets.remove(id) != null) {
                        emit("TorWebSocketError", id) {
                            it.putString("message", t.message ?: t.toString())
                        }
                        // mirror React Native's WebSocket, which emits
                        // close after error
                        emit("TorWebSocketClose", id)
                    }
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(code, reason)
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    if (sockets.remove(id) != null) {
                        emit("TorWebSocketClose", id) {
                            it.putInt("code", code)
                            it.putString("reason", reason)
                        }
                    }
                }
            }
        )
        sockets[id] = socket
    }

    @ReactMethod
    fun send(id: String, message: String) {
        sockets[id]?.send(message)
    }

    @ReactMethod
    fun close(id: String) {
        sockets.remove(id)?.close(1000, null)
    }

    // Close every stream when React tears the module down, as React
    // Native's WebSocketModule does. Otherwise the streams outlive the JS
    // runtime that opened them: lnd keeps the orphaned channel acceptor
    // registered and rejects inbound channel opens once it times out
    // waiting for an answer that never comes.
    override fun invalidate() {
        invalidated = true
        for (socket in sockets.values) {
            socket.close(1001 /* endpoint is going away */, null)
        }
        sockets.clear()
        super.invalidate()
    }

    // Required stubs for NativeEventEmitter on the new architecture interop
    @ReactMethod
    fun addListener(eventName: String) {}

    @ReactMethod
    fun removeListeners(count: Int) {}
}
