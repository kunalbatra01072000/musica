package expo.modules.musicastudio

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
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
  /** Remixes render on their own thread too (they can take a while for long mixes). */
  private val remixing = Executors.newSingleThreadExecutor()
  @Volatile private var remixCancelled = false
  /** Chord analysis (Guitar mode) runs on its own thread. */
  private val charting = Executors.newSingleThreadExecutor()
  @Volatile private var chordsCancelled = false
  /** Lyric videos encode on their own thread. */
  private val filming = Executors.newSingleThreadExecutor()
  @Volatile private var videoCancelled = false
  private val main = Handler(Looper.getMainLooper())
  private var separator: Separator? = null
  @Volatile private var engine: StudioEngine? = null
  /** Bumped by load/unload, so a load that finishes after the screen closed (or a newer load) is dropped. */
  @Volatile private var generation = 0
  private var ticking = false
  /** The tuner's own mic, when it isn't sharing the engine's. */
  private var tunerMic: TunerMic? = null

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

    // render() takes spanFrom / spanTo (vocal layering).
    Constant("renderSpan") { true }

    // What renderMix understands beyond the first remixes (src/remix/plan.ts checks before using).
    // What the live engine's setMix understands beyond the key (src/guitar checks before offering it).
    Constant("liveFeatures") { listOf("speed") }

    Constant("mixFeatures") { listOf("tape", "reverb", "crackle", "spanCache") }

    Events("onSeparateProgress", "onTick", "onEnded", "onInterrupted", "onRemixProgress", "onVideoProgress", "onChordsProgress", "onTunerFrame")

    AsyncFunction("analyzeChords") { input: String, outPath: String, modelPath: String?, promise: Promise ->
      val ctx = context
      chordsCancelled = false
      charting.execute {
        android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND)
        try {
          var last = -1.0
          val r = ChordAnalyzer.run(ctx, uriOf(input), fileOf(outPath), modelPath?.let { fileOf(it) }, { chordsCancelled }) { p ->
            if (p - last >= 0.05 || p >= 1.0) {
              last = p
              sendEvent("onChordsProgress", mapOf("progress" to p))
            }
          }
          promise.resolve(mapOf("frames" to r.frames, "classes" to r.classes, "hop" to ChordAnalyzer.HOP.toDouble() / ChordAnalyzer.RATE))
        } catch (e: Throwable) {
          promise.reject(CodedException(e.message ?: e.toString(), e))
        }
      }
    }

    Function("cancelChords") {
      chordsCancelled = true
    }

    // Tuner: streams the mic as onTunerFrame { samples, rate }. Shares the engine's mic when one is
    // open (Guitar mode), so two captures never fight; otherwise opens its own.
    AsyncFunction("startTuner") {
      stopTuner()
      val ctx = context
      if (ContextCompat.checkSelfPermission(ctx, android.Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
        throw CodedException("Allow microphone access for musica to use the tuner")
      }
      val stream = TunerStream { x, rate ->
        sendEvent("onTunerFrame", mapOf("samples" to x.map { it.toDouble() }, "rate" to rate))
      }
      val e = engine
      if (e != null && e.micOn) {
        e.tunerSink = stream
        mapOf("shared" to true)
      } else {
        val m = TunerMic(stream)
        m.start()
        tunerMic = m
        mapOf("shared" to false)
      }
    }

    Function("stopTuner") { stopTuner() }

    AsyncFunction("renderVideo") { specJson: String, outPath: String, promise: Promise ->
      val ctx = context
      videoCancelled = false
      filming.execute {
        android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND)
        try {
          val out = fileOf(outPath)
          var last = -1.0
          val duration = LyricVideo.render(ctx, specJson, out, { videoCancelled }) { p ->
            if (p - last >= 0.01 || p >= 1.0) {
              last = p
              sendEvent("onVideoProgress", mapOf("progress" to p))
            }
          }
          promise.resolve(mapOf("path" to Uri.fromFile(out).toString(), "duration" to duration))
        } catch (e: Throwable) {
          promise.reject(CodedException(e.message ?: e.toString(), e))
        }
      }
    }

    Function("cancelVideo") {
      videoCancelled = true
    }

    AsyncFunction("renderMix") { planJson: String, outPath: String, promise: Promise ->
      val ctx = context
      remixCancelled = false
      remixing.execute {
        android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND)
        try {
          val out = fileOf(outPath)
          val duration = RemixRenderer.render(ctx, planJson, out, { remixCancelled }) { p ->
            sendEvent("onRemixProgress", mapOf("progress" to p))
          }
          promise.resolve(mapOf("path" to Uri.fromFile(out).toString(), "duration" to duration))
        } catch (e: Throwable) {
          promise.reject(CodedException(e.message ?: e.toString(), e))
        }
      }
    }

    Function("cancelRemix") {
      remixCancelled = true
    }

    AsyncFunction("collage") { paths: List<String>, outPath: String, promise: Promise ->
      remixing.execute {
        try {
          RemixRenderer.collage(paths, fileOf(outPath))
          promise.resolve(Uri.fromFile(fileOf(outPath)).toString())
        } catch (e: Throwable) {
          promise.reject(CodedException(e.message ?: e.toString(), e))
        }
      }
    }

    AsyncFunction("separate") { input: String, outDir: String, modelPath: String, promise: Promise ->
      val ctx = context
      val sep = Separator(ctx)
      separator = sep
      separating.execute {
        // Songs are prepared while music keeps playing: the UI and playback come first. ONNX's
        // worker threads are created from this thread and inherit its priority.
        android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND)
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
          promise.resolve(Yin.track(x.data, 16000, maxOf(1, (16000 * hopMs / 1000).toInt()), size = x.size).toList())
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
          e.onInterrupted = { main.post { sendEvent("onInterrupted", mapOf<String, Any>()) } }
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
      engine?.tunerSink = null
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
            (opts["spanFrom"] as? Number)?.toDouble(), (opts["spanTo"] as? Number)?.toDouble(),
          )
          promise.resolve(mapOf("path" to Uri.fromFile(out).toString(), "duration" to duration))
        } catch (e: Throwable) {
          promise.reject(CodedException(e.message ?: e.toString(), e))
        }
      }
    }

    // "Karaoke ready" notifications (the POST_NOTIFICATIONS prompt is shown from JS).
    AsyncFunction("requestNotifications") {
      Build.VERSION.SDK_INT < 33 ||
        ContextCompat.checkSelfPermission(context, android.Manifest.permission.POST_NOTIFICATIONS) ==
        PackageManager.PERMISSION_GRANTED
    }

    Function("notify") { title: String, body: String ->
      val ctx = context
      val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        nm.createNotificationChannel(NotificationChannel("karaoke", "Karaoke", NotificationManager.IMPORTANCE_DEFAULT))
      }
      val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)
      val tap = launch?.let {
        PendingIntent.getActivity(ctx, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
      }
      val n = NotificationCompat.Builder(ctx, "karaoke")
        .setSmallIcon(android.R.drawable.ic_btn_speak_now)
        .setContentTitle(title)
        .setContentText(body)
        .setAutoCancel(true)
        .apply { if (tap != null) setContentIntent(tap) }
        .build()
      try {
        nm.notify((System.currentTimeMillis() % Int.MAX_VALUE).toInt(), n)
      } catch (_: SecurityException) {
        // Notifications not allowed.
      }
    }

    OnDestroy {
      stopTuner()
      stopTicking()
      engine?.release()
      engine = null
      work.shutdown()
      separating.shutdown()
      remixing.shutdown()
      filming.shutdown()
      charting.shutdown()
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

  private fun stopTuner() {
    engine?.tunerSink = null
    tunerMic?.stop()
    tunerMic = null
  }
}
