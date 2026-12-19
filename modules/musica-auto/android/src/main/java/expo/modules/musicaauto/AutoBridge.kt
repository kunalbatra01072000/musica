package expo.modules.musicaauto

import android.content.Context
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.facebook.react.ReactApplication
import com.google.common.util.concurrent.ListenableFuture
import com.google.common.util.concurrent.SettableFuture
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * Connects the Android Auto service with the JS runtime.
 * Messages to JS wait in an outbox until JS listens; if the app isn't running (Android Auto
 * started the process), the React runtime is started headlessly so the library can be served.
 */
object AutoBridge {
  private const val TAG = "MusicaAuto"
  private const val TIMEOUT_MS = 15_000L
  private val main = Handler(Looper.getMainLooper())
  private val outbox = ArrayDeque<Pair<String, Bundle>>()
  private val pending = ConcurrentHashMap<String, SettableFuture<String>>()

  @Volatile private var module: MusicaAutoModule? = null
  @Volatile private var listening = false
  private var service: MusicaAutoService? = null
  private var player: AutoPlayer? = null
  private var lastState: String? = null
  private var appContext: Context? = null
  private var bootRequested = false

  // ---- lifecycle (main thread) ----

  fun attachService(s: MusicaAutoService, p: AutoPlayer) {
    service = s
    player = p
    appContext = s.applicationContext
    lastState?.let { p.update(Snapshot.parse(s, it)) }
    // Make sure JS is up so the car sees the current state and library quickly.
    if (module == null || !listening) bootJs()
  }

  fun detachService(s: MusicaAutoService) {
    if (service === s) {
      service = null
      player = null
    }
  }

  fun attachModule(m: MusicaAutoModule, context: Context?) {
    module = m
    if (context != null) appContext = context.applicationContext
  }

  fun detachModule(m: MusicaAutoModule) {
    if (module === m) {
      module = null
      listening = false
      bootRequested = false
    }
  }

  fun setListening(on: Boolean) {
    listening = on
    if (on) main.post { flush() }
  }

  // ---- JS -> native ----

  fun setState(json: String) = main.post {
    lastState = json
    val s = service ?: return@post
    player?.update(Snapshot.parse(s, json))
  }

  fun respond(requestId: String, json: String) {
    pending.remove(requestId)?.set(json)
  }

  fun notifyLibraryChanged() = main.post { service?.notifyLibraryChanged() }

  // ---- native -> JS ----

  fun command(type: String, extras: Bundle.() -> Unit = {}) =
    emit("onCommand", Bundle().apply { putString("type", type); extras() })

  /** Asks JS for library data; resolves with JSON (or "[]" on timeout). */
  fun request(kind: String, args: Bundle.() -> Unit): ListenableFuture<String> {
    val id = UUID.randomUUID().toString()
    val future = SettableFuture.create<String>()
    pending[id] = future
    emit("onRequest", Bundle().apply { putString("requestId", id); putString("kind", kind); args() })
    main.postDelayed({ pending.remove(id)?.set("[]") }, TIMEOUT_MS)
    return future
  }

  private fun emit(name: String, body: Bundle) = main.post {
    val m = module
    if (m != null && listening) {
      m.emit(name, body)
    } else {
      outbox.addLast(name to body)
      while (outbox.size > 64) outbox.removeFirst()
      bootJs()
    }
  }

  private fun flush() {
    val m = module ?: return
    if (!listening) return
    while (outbox.isNotEmpty()) {
      val (name, body) = outbox.removeFirst()
      m.emit(name, body)
    }
  }

  private fun bootJs() {
    if (bootRequested || module != null) return
    val app = appContext?.applicationContext as? ReactApplication ?: return
    bootRequested = true
    try {
      app.reactHost?.start()
    } catch (e: Throwable) {
      bootRequested = false
      Log.w(TAG, "Couldn't start the JS runtime for Android Auto", e)
    }
  }
}
