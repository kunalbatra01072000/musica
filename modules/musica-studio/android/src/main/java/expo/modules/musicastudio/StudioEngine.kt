package expo.modules.musicastudio

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.audio.SonicAudioProcessor
import androidx.media3.common.util.UnstableApi
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.pow
import kotlin.math.sqrt

data class StudioMix(
  val music: Float = 1f,
  val guide: Float = 0f,
  val voice: Float = 0.8f,
  val echo: Float = 0f,
  val reverb: Float = 0.25f,
  val key: Float = 0f,
  /** Live engine only: tempo 0.5..1 without changing pitch (Guitar mode practice). */
  val speed: Float = 1f,
) {
  companion object {
    fun from(m: Map<String, Any?>?): StudioMix {
      fun f(k: String, d: Float) = (m?.get(k) as? Number)?.toFloat() ?: d
      return StudioMix(f("music", 1f), f("guide", 0f), f("voice", 0.8f), f("echo", 0f), f("reverb", 0.25f), f("key", 0f), f("speed", 1f).coerceIn(0.5f, 1f))
    }
  }
}

/** Key shift and slow-down (Sonic) for 16-bit stereo; a no-op at 0 semitones and full speed. */
@OptIn(UnstableApi::class)
class KeyShifter(private val rate: Int) {
  private var sonic: SonicAudioProcessor? = null
  private var key = 0f
  private var speed = 1f
  private var out = ShortArray(0)
  private var inBuf: ByteBuffer = ByteBuffer.allocateDirect(0)

  fun setKey(semitones: Float, newSpeed: Float = 1f) {
    val plain = semitones == 0f && newSpeed == 1f
    if (semitones == key && newSpeed == speed && (plain || sonic != null)) return
    key = semitones
    speed = newSpeed
    sonic = if (plain) null else SonicAudioProcessor().apply {
      // Sonic's speed changes the tempo only; the pitch stays (setPitch is the key change).
      setSpeed(newSpeed)
      setPitch(2.0.pow(semitones / 12.0).toFloat())
      configure(AudioProcessor.AudioFormat(rate, 2, C.ENCODING_PCM_16BIT))
      flush(AudioProcessor.StreamMetadata.DEFAULT)
    }
  }

  fun reset() {
    sonic?.flush(AudioProcessor.StreamMetadata.DEFAULT)
  }

  /** Processes interleaved stereo samples; returns the output and its sample count (may differ). */
  fun process(input: ShortArray, n: Int): Pair<ShortArray, Int> {
    val s = sonic ?: return input to n
    if (inBuf.capacity() < n * 2) inBuf = ByteBuffer.allocateDirect(n * 2).order(ByteOrder.nativeOrder())
    inBuf.clear()
    inBuf.asShortBuffer().put(input, 0, n)
    inBuf.limit(n * 2)
    s.queueInput(inBuf)
    val o = s.output.order(ByteOrder.nativeOrder())
    val count = o.remaining() / 2
    if (out.size < count) out = ShortArray(count)
    o.asShortBuffer().get(out, 0, count)
    return out to count
  }
}

/**
 * The live karaoke engine: instrumental + guide vocal from memory-mapped PCM, key-shifted, out
 * through a low-latency AudioTrack; the mic (with echo/reverb) is mixed in for monitoring and
 * tapped for recording and live pitch.
 */
/** The device's native output rate: the engine (and mixing, to reuse its decoded stems) runs at it. */
fun outputRate(context: Context): Int =
  (context.getSystemService(Context.AUDIO_SERVICE) as AudioManager)
    .getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE)?.toIntOrNull() ?: 48000

class StudioEngine(private val context: Context) {
  private val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  val rate: Int = outputRate(context)

  private var music: PcmFile? = null
  private var guide: PcmFile? = null
  private var track: AudioTrack? = null
  private var record: AudioRecord? = null
  /** The mic is open (permission was granted when the song loaded). */
  val micOn get() = record != null
  /** Gets the raw mic too while the tuner is open over this engine. */
  @Volatile var tunerSink: TunerStream? = null
  private var outThread: Thread? = null
  private var inThread: Thread? = null
  @Volatile private var alive = false

  @Volatile var playing = false
    private set
  /** Stem frame the output thread reads next. */
  @Volatile private var songFrame = 0
  @Volatile private var mix = StudioMix()
  @Volatile private var monitorWanted = false
  @Volatile private var framesWritten = 0L
  private val key = KeyShifter(rate)
  private val lock = Object()
  /** Separate from [lock]: encoding the take mustn't hold up the output thread. */
  private val recLock = Object()

  // Monitor: mic samples (after effects) waiting to be mixed into the output.
  private val ring = FloatArray(8192)
  @Volatile private var ringWrite = 0L
  @Volatile private var ringRead = 0L
  private val fx = VoiceFx(rate)

  private var recorder: AacWriter? = null
  private var recordStart = 0.0
  private var recordFrames = 0L
  private var inputLatencyMs = 20.0

  @Volatile var lastPitch = 0f
    private set
  @Volatile var lastLevel = 0f
    private set
  var onEnded: (() -> Unit)? = null
  /** Another app (an alarm, a call) took the audio while playing: playback has paused. */
  var onInterrupted: (() -> Unit)? = null

  private var focusRequest: AudioFocusRequest? = null
  private val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
    if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
      if (playing) {
        pause()
        onInterrupted?.invoke()
      }
    }
  }

  private fun requestFocus() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val req = focusRequest ?: AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
        .setAudioAttributes(
          AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build(),
        )
        .setOnAudioFocusChangeListener(focusListener)
        .build()
        .also { focusRequest = it }
      audio.requestAudioFocus(req)
    } else {
      @Suppress("DEPRECATION")
      audio.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN)
    }
  }

  private fun abandonFocus() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      focusRequest?.let { audio.abandonAudioFocusRequest(it) }
    } else {
      @Suppress("DEPRECATION")
      audio.abandonAudioFocus(focusListener)
    }
  }

  val frames: Int get() = music?.frames ?: 0
  val duration: Double get() = frames.toDouble() / rate

  fun load(instrumental: Uri, vocals: Uri, hasMic: Boolean): Double {
    val m = AudioIO.cachedPcm(context, instrumental, "studio-music", rate)
    val g = AudioIO.cachedPcm(context, vocals, "studio-guide", rate)
    music = m
    guide = g
    val minBuf = AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_STEREO, AudioFormat.ENCODING_PCM_16BIT)
    val builder = AudioTrack.Builder()
      .setAudioAttributes(
        AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
          .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build(),
      )
      .setAudioFormat(
        AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(rate)
          .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO).build(),
      )
      .setBufferSizeInBytes(minBuf * 2)
      .setTransferMode(AudioTrack.MODE_STREAM)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) builder.setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY)
    track = builder.build()
    alive = true
    outThread = Thread(::outputLoop, "studio-out").apply {
      priority = Thread.MAX_PRIORITY
      start()
    }
    if (hasMic) startMic()
    return duration
  }

  @SuppressLint("MissingPermission")
  private fun startMic() {
    val minIn = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
    if (minIn <= 0) return
    val source = if (Build.VERSION.SDK_INT >= 29) MediaRecorder.AudioSource.VOICE_PERFORMANCE else MediaRecorder.AudioSource.MIC
    val r = try {
      AudioRecord.Builder().setAudioSource(source)
        .setAudioFormat(
          AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(rate)
            .setChannelMask(AudioFormat.CHANNEL_IN_MONO).build(),
        )
        .setBufferSizeInBytes(minIn * 2).build()
    } catch (_: Exception) {
      return
    }
    if (r.state != AudioRecord.STATE_INITIALIZED) {
      r.release()
      return
    }
    record = r
    inputLatencyMs = minIn / 2.0 / rate * 1000 + 10
    r.startRecording()
    inThread = Thread(::inputLoop, "studio-in").apply {
      priority = Thread.MAX_PRIORITY
      start()
    }
  }

  fun release() {
    alive = false
    playing = false
    outThread?.join(500)
    inThread?.join(500)
    synchronized(recLock) {
      try {
        recorder?.close()
      } catch (_: Exception) {
      }
      recorder = null
    }
    track?.release()
    track = null
    record?.let {
      try {
        it.stop()
      } catch (_: Exception) {
      }
      it.release()
    }
    record = null
    abandonFocus()
    onInterrupted = null
    // The decoded stems stay in the cache for the next session and for mixing (see cachedPcm).
    music?.close()
    guide?.close()
    music = null
    guide = null
  }

  // ---------- Transport ----------

  fun play() {
    if (playing || frames == 0) return
    requestFocus()
    key.reset()
    track?.play()
    playing = true
  }

  fun pause() {
    if (!playing) return
    val heard = heardFrame()
    playing = false
    synchronized(lock) {
      track?.pause()
      track?.flush()
      framesWritten = 0
      songFrame = heard
      key.reset()
    }
  }

  fun seek(seconds: Double) {
    val wasPlaying = playing
    if (wasPlaying) pause()
    songFrame = (seconds.coerceIn(0.0, duration) * rate).toInt()
    if (wasPlaying) play()
  }

  private fun heardFrame(): Int {
    val t = track ?: return songFrame
    if (!playing) return songFrame
    val queued = framesWritten - (t.playbackHeadPosition.toLong() and 0xffffffffL)
    // Slowed down, each output frame waiting in the track is less than one frame of the song.
    return (songFrame - queued.coerceAtLeast(0) * mix.speed).toInt().coerceIn(0, frames)
  }

  /** Position you're hearing, seconds. */
  fun position(): Double = heardFrame().toDouble() / rate

  fun latencyMs(): Double {
    val t = track ?: return inputLatencyMs
    val queued = (framesWritten - (t.playbackHeadPosition.toLong() and 0xffffffffL)).coerceAtLeast(0)
    return queued * 1000.0 / rate + inputLatencyMs
  }

  // ---------- Mix ----------

  fun setMix(m: StudioMix) {
    if (m.speed != mix.speed && playing) {
      // Audio already queued was made at the old speed: restart from where you are.
      pause()
      mix = m
      play()
    } else {
      mix = m
    }
    fx.echo = m.echo
    fx.reverb = m.reverb
  }

  fun setMonitor(on: Boolean) {
    monitorWanted = on
  }

  fun route(): Pair<Boolean, Boolean> {
    val outs = audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
    val wired = outs.any {
      it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET || it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
        it.type == AudioDeviceInfo.TYPE_USB_HEADSET || it.type == AudioDeviceInfo.TYPE_USB_DEVICE
    }
    val bt = outs.any {
      it.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
        (Build.VERSION.SDK_INT >= 31 && it.type == AudioDeviceInfo.TYPE_BLE_HEADSET)
    }
    return wired to bt
  }

  private fun monitoring(): Boolean = monitorWanted && record != null && route().first

  // ---------- Threads ----------

  private fun outputLoop() {
    val block = 256
    val buf = ShortArray(block * 2)
    var lastKey = Float.NaN
    var lastSpeed = Float.NaN
    var monitorCheck = 0
    var monitor = false
    while (alive) {
      if (!playing) {
        Thread.sleep(8)
        continue
      }
      val m = music ?: break
      val g = guide ?: break
      val mx = mix
      if (mx.key != lastKey || mx.speed != lastSpeed) {
        lastKey = mx.key
        lastSpeed = mx.speed
        synchronized(lock) { key.setKey(mx.key, mx.speed) }
      }
      if (monitorCheck-- <= 0) {
        // Re-checked a few times a second: unplugging headphones stops monitoring (no feedback).
        monitor = monitoring()
        monitorCheck = 40
      }
      var n = 0
      synchronized(lock) {
        val start = songFrame
        val count = minOf(block, frames - start)
        if (count <= 0) {
          n = -1
        } else {
          for (f in 0 until count) {
            val i = start + f
            for (c in 0 until 2) {
              val v = m.get(i, c) * mx.music + g.get(i, c) * mx.guide
              buf[f * 2 + c] = (v.coerceIn(-1f, 1f) * 32767f).toInt().toShort()
            }
          }
          songFrame = start + count
          n = count * 2
        }
      }
      if (n < 0) {
        playing = false
        onEnded?.invoke()
        continue
      }
      val (outBuf, outN) = synchronized(lock) { key.process(buf, n) }
      if (outN == 0) continue
      if (monitor) mixMonitor(outBuf, outN, mx.voice)
      val written = track?.write(outBuf, 0, outN) ?: 0
      if (written > 0) framesWritten += written / 2
    }
  }

  /** Adds the waiting mic samples to the output, keeping the delay to a couple of blocks. */
  private fun mixMonitor(out: ShortArray, n: Int, gain: Float) {
    val frames = n / 2
    var available = ringWrite - ringRead
    if (available > 512) {
      ringRead = ringWrite - 256
      available = 256
    }
    for (f in 0 until frames) {
      if (available <= 0) break
      val v = ring[(ringRead % ring.size).toInt()] * gain
      ringRead++
      available--
      for (c in 0 until 2) {
        val s = out[f * 2 + c] + (v * 32767f).toInt()
        out[f * 2 + c] = s.coerceIn(-32768, 32767).toShort()
      }
    }
  }

  private fun inputLoop() {
    val r = record ?: return
    val buf = ShortArray(256)
    val analysis = FloatArray(1024)
    val scratch = FloatArray(1024)
    var fill = 0L
    val step = rate / 16000.0
    var phase = 0.0
    var acc = 0f
    var count = 0
    var sinceYin = 0
    while (alive) {
      val n = r.read(buf, 0, buf.size)
      if (n <= 0) continue
      var sum = 0f
      val monitor = monitorWanted
      for (i in 0 until n) {
        val x = buf[i] / 32768f
        sum += x * x
        if (monitor) {
          ring[(ringWrite % ring.size).toInt()] = fx.process(x)
          ringWrite++
        }
        acc += x
        count++
        phase += 1
        if (phase >= step) {
          phase -= step
          analysis[(fill % analysis.size).toInt()] = acc / count
          fill++
          acc = 0f
          count = 0
        }
      }
      lastLevel = minOf(1f, sqrt(sum / n) * 4)
      tunerSink?.feed(buf, n, rate)
      sinceYin += n
      if (fill >= analysis.size && sinceYin >= rate / 45) {
        sinceYin = 0
        val head = (fill % analysis.size).toInt()
        for (i in analysis.indices) scratch[i] = analysis[(head + i) % analysis.size]
        lastPitch = Yin.pitch(scratch, 0, scratch.size, 16000)
      }
      synchronized(recLock) {
        recorder?.let {
          it.writeShorts(buf, n)
          recordFrames += n
        }
      }
    }
  }

  // ---------- Recording ----------

  fun startRecording(out: File) {
    if (record == null) throw StudioException("Microphone isn't available")
    out.delete()
    val w = AacWriter(out, rate, 1, 160_000)
    synchronized(recLock) {
      recordStart = position()
      recordFrames = 0
      recorder = w
    }
  }

  /** Returns song start (s), duration (s) and the input latency to remove (ms). */
  fun stopRecording(): Triple<Double, Double, Double> {
    val w: AacWriter?
    val frames: Long
    val start: Double
    synchronized(recLock) {
      w = recorder
      recorder = null
      frames = recordFrames
      start = recordStart
    }
    w?.close()
    // The take starts at the position heard then; only the mic's own delay remains.
    return Triple(start, frames.toDouble() / rate, inputLatencyMs)
  }
}
