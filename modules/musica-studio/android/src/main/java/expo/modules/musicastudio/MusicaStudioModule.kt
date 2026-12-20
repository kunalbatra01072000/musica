package expo.modules.musicastudio

import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.content.pm.PackageManager
import androidx.core.content.ContextCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.concurrent.Executors

private fun uriOf(s: String): Uri = if (s.contains("://")) Uri.parse(s) else Uri.fromFile(File(s))

private fun fileOf(s: String): File = File(if (s.startsWith("file://")) Uri.parse(s).path ?: s.removePrefix("file://") else s)

/** Karaoke: vocal separation, the live engine and offline mixing. See src/native/studio.ts. */
class MusicaStudioModule : Module() {
  private val work = Executors.newSingleThreadExecutor()
  /** Separation takes minutes; it gets its own thread so loading and mixing aren't held up. */
  private val separating = Executors.newSingleThreadExecutor()
  private val main = Handler(Looper.getMainLooper())
  private var separator: Separator? = null
  @Volatile private var engine: StudioEngine? = null
  /** Bumped by load/unload, so a load that finishes after the screen closed (or a newer load) is dropped. */
  @Volatile private var generation = 0
  private var ticking = false

  private val context get() = appContext.reactContext ?: throw CodedException("No context")

  private val tick = object : Runnable {
    override fun run() {
      val e = engine ?: return
      sendEvent(
        "onTick",
        mapOf("position" to e.position(), "playing" to e.playing, "pitch" to e.lastPitch.toDouble(), "level" to e.lastLevel.toDouble()),
      )
      if (ticking) main.postDelayed(this, 33)
    }
  }

  override fun definition() = ModuleDefinition {
    Name("MusicaStudio")

    Events("onSeparateProgress", "onTick", "onEnded")

    AsyncFunction("separate") { input: String, outDir: String, modelPath: String, promise: Promise ->
      val ctx = context
      val sep = Separator(ctx)
      separator = sep
      separating.execute {
        try {
          var last = -1.0
          val r = sep.run(uriOf(input), fileOf(outDir), fileOf(modelPath)) { p ->
            if (p - last >= 0.01 || p >= 1.0) {
              last = p
              sendEvent("onSeparateProgress", mapOf("progress" to p))
            }
          }
          promise.resolve(
            mapOf(
              "vocals" to Uri.fromFile(r.vocals).toString(),
              "instrumental" to Uri.fromFile(r.instrumental).toString(),
              "duration" to r.duration,
            ),
          )
        } catch (e: Throwable) {
          promise.reject(CodedException(e.message ?: e.toString(), e))
        } finally {
          separator = null
        }
      }
    }

    Function("cancelSeparation") {
      separator?.cancel()
    }

    AsyncFunction("pitchTrack") { input: String, hopMs: Double, promise: Promise ->
      val ctx = context
      work.execute {
        try {
          val x = AudioIO.decodeMono(ctx, uriOf(input), 16000)
          promise.resolve(Yin.track(x, 16000, maxOf(1, (16000 * hopMs / 1000).toInt())).toList())
        } catch (e: Throwable) {
          promise.reject(CodedException(e.message ?: e.toString(), e))
        }
      }
    }

    AsyncFunction("load") { instrumental: String, vocals: String, promise: Promise ->
      val ctx = context
      stopTicking()
      engine?.release()
      engine = null
      val gen = ++generation
      work.execute {
        try {
          if (gen != generation) throw CodedException("Unloaded")
          val e = StudioEngine(ctx)
          val hasMic = ContextCompat.checkSelfPermission(ctx, android.Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
          val duration = try {
            e.load(uriOf(instrumental), uriOf(vocals), hasMic)
          } catch (t: Throwable) {
            e.release()
            throw t
          }
          if (gen != generation) {
            e.release()
            throw CodedException("Unloaded")
          }
          e.onEnded = { main.post { sendEvent("onEnded", mapOf<String, Any>()) } }
          engine?.release()
          engine = e
          main.post { startTicking() }
          promise.resolve(mapOf("duration" to duration))
        } catch (e: Throwable) {
          promise.reject(CodedException(e.message ?: e.toString(), e))
        }
      }
    }

    Function("play") { engine?.play() }
    Function("pause") { engine?.pause() }
    Function("seek") { seconds: Double -> engine?.seek(seconds) }
    Function("setMix") { mix: Map<String, Any?> -> engine?.setMix(StudioMix.from(mix)) }
    Function("setMonitor") { on: Boolean -> engine?.setMonitor(on) }

    Function("route") {
      val e = engine
      val (wired, bt) = e?.route() ?: (false to false)
      mapOf("headphones" to wired, "bluetooth" to bt, "latencyMs" to (e?.latencyMs() ?: 0.0))
    }

    AsyncFunction("startRecording") { outPath: String ->
      val e = engine ?: throw CodedException("Nothing loaded")
      e.startRecording(fileOf(outPath))
    }

    AsyncFunction("stopRecording") { promise: Promise ->
      val e = engine ?: return@AsyncFunction promise.reject(CodedException("Nothing loaded"))
      work.execute {
        try {
          val (start, duration, latency) = e.stopRecording()
          promise.resolve(mapOf("songStart" to start, "duration" to duration, "latencyMs" to latency))
        } catch (ex: Throwable) {
          promise.reject(CodedException(ex.message ?: ex.toString(), ex))
        }
      }
    }

    Function("unload") {
      generation++
      stopTicking()
      engine?.release()
      engine = null
    }

    AsyncFunction("render") { opts: Map<String, Any?>, promise: Promise ->
      val ctx = context
      work.execute {
        try {
          fun str(k: String) = opts[k] as? String ?: throw StudioException("Missing $k")
          @Suppress("UNCHECKED_CAST")
          val mix = StudioMix.from(opts["mix"] as? Map<String, Any?>)
          val out = fileOf(str("out"))
          val duration = StudioRenderer.render(
            ctx, uriOf(str("instrumental")), uriOf(str("vocals")), uriOf(str("voice")), out, mix,
            (opts["songStart"] as? Number)?.toDouble() ?: 0.0, (opts["offsetMs"] as? Number)?.toDouble() ?: 0.0,
          )
          promise.resolve(mapOf("path" to Uri.fromFile(out).toString(), "duration" to duration))
        } catch (e: Throwable) {
          promise.reject(CodedException(e.message ?: e.toString(), e))
        }
      }
    }

    OnDestroy {
      stopTicking()
      engine?.release()
      engine = null
      work.shutdown()
      separating.shutdown()
    }
  }

  private fun startTicking() {
    if (ticking) return
    ticking = true
    main.post(tick)
  }

  private fun stopTicking() {
    ticking = false
    main.removeCallbacks(tick)
  }
}
