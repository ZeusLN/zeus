package app.zeusln.zeus

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

// Copies secrets (seed phrases, channel backups) for utils/ClipboardUtils.
// The clip is marked sensitive, so Android 13+ hides its text in the
// clipboard preview that appears after a copy.
//
// The clip is also cleared at its expiry. Android 10+ only lets the app with
// window focus read the clipboard, but lets any app write or clear it. At the
// expiry:
// - if ZEUS has window focus, nothing is done here: the timed clear in
//   ClipboardUtils reads the clipboard and clears it only if it still holds
//   the secret.
// - if not, the clipboard is cleared without reading it, so text the user
//   copied in another app since the secret is removed as well.
// A clipboard change that ZEUS is told about (Android only reports changes
// while ZEUS may read the clipboard) cancels the clear when the clip no
// longer holds the secret, so text copied in ZEUS afterwards is kept.
// The clear runs on the main looper. It is lost if Android kills the process,
// and runs late if Android has frozen the process (cached apps freezer).
class SensitiveClipboardModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private val clipboard: ClipboardManager by lazy {
        reactApplicationContext
            .getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    }
    private val mainHandler = Handler(Looper.getMainLooper())

    // Clear of the latest copy. setString runs on the native modules thread
    // and PendingClear on the main thread, so both hold this lock.
    private val lock = Any()
    private var pendingClear: PendingClear? = null

    override fun getName(): String = "SensitiveClipboard"

    @ReactMethod
    fun setString(value: String, expiresInMs: Double, promise: Promise) {
        try {
            synchronized(lock) {
                cancelPendingClear()
                val clip = ClipData.newPlainText("", value)
                clip.description.extras = PersistableBundle().apply {
                    putBoolean(IS_SENSITIVE_KEY, true)
                }
                clipboard.setPrimaryClip(clip)
                if (expiresInMs > 0 && expiresInMs.isFinite()) {
                    val clear = PendingClear(value)
                    pendingClear = clear
                    clipboard.addPrimaryClipChangedListener(clear)
                    mainHandler.postDelayed(clear, expiresInMs.toLong())
                }
            }
            promise.resolve(null)
        } catch (e: Exception) {
            promise.reject("ERR_SENSITIVE_CLIPBOARD", e.message, e)
        }
    }

    // Callers hold lock
    private fun cancelPendingClear() {
        val clear = pendingClear ?: return
        pendingClear = null
        mainHandler.removeCallbacks(clear)
        clipboard.removePrimaryClipChangedListener(clear)
    }

    private inner class PendingClear(private val value: String) :
        Runnable, ClipboardManager.OnPrimaryClipChangedListener {

        // At the expiry, on the main thread
        override fun run() {
            synchronized(lock) {
                if (pendingClear !== this) return
                cancelPendingClear()
                // ClipboardUtils reads and compares the clip while ZEUS has focus
                if (reactApplicationContext.currentActivity?.hasWindowFocus() == true) return
                clipboard.clearPrimaryClip()
            }
        }

        // Android calls this only while ZEUS may read the clipboard. If the
        // read is refused anyway (focus lost since), the clear stays pending.
        override fun onPrimaryClipChanged() {
            synchronized(lock) {
                if (pendingClear !== this) return
                val clip = clipboard.primaryClip ?: return
                if (clip.itemCount == 0 || clip.getItemAt(0).text?.toString() != value) {
                    cancelPendingClear()
                }
            }
        }
    }

    companion object {
        // ClipDescription.EXTRA_IS_SENSITIVE is API 33+. Below that the same
        // key is set as a string, as the Android clipboard docs suggest.
        private val IS_SENSITIVE_KEY =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU)
                ClipDescription.EXTRA_IS_SENSITIVE
            else
                "android.content.extra.IS_SENSITIVE"
    }
}
