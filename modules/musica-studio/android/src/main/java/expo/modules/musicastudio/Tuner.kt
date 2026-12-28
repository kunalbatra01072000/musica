package expo.modules.musicastudio

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder

/**
 * The tuner's mic feed: 16-bit mic samples halved in rate (about 24 kHz, plenty for a guitar's
 * fundamentals) and handed out in hops of 1024. Pitch detection is in JS (src/guitar/tuner.ts).
 */
class TunerStream(private val emit: (FloatArray, Int) -> Unit) {
  private val hop = 1024
  private val out = FloatArray(hop)
  private var fill = 0
  private var odd = false
  private var held = 0f

  fun feed(buf: ShortArray, n: Int, srcRate: Int) {
    for (i in 0 until n) {
      val x = buf[i] / 32768f
      if (!odd) {
        held = x
        odd = true
        continue
      }
      odd = false
      out[fill++] = (held + x) * 0.5f
      if (fill == hop) {
        emit(out.copyOf(), srcRate / 2)
        fill = 0
      }
    }
  }
}

/** Its own mic, when no Studio engine has one open (the tuner on its own). */
class TunerMic(private val stream: TunerStream) {
  @Volatile private var alive = false
  private var record: AudioRecord? = null
  private var thread: Thread? = null

  @SuppressLint("MissingPermission")
  fun start() {
    // Raw-ish input: no gain control or noise suppression bending the note.
    val source = if (android.os.Build.VERSION.SDK_INT >= 24) MediaRecorder.AudioSource.UNPROCESSED else MediaRecorder.AudioSource.VOICE_RECOGNITION
    var r: AudioRecord? = null
    for (src in listOf(source, MediaRecorder.AudioSource.VOICE_RECOGNITION, MediaRecorder.AudioSource.MIC)) {
      for (rate in intArrayOf(48000, 44100)) {
        val min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (min <= 0) continue
        val c = try {
          AudioRecord(src, rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min * 2, 8192))
        } catch (_: Exception) {
          null
        } ?: continue
        if (c.state == AudioRecord.STATE_INITIALIZED) {
          r = c
          break
        }
        c.release()
      }
      if (r != null) break
    }
    val rec = r ?: throw StudioException("The microphone isn't available")
    record = rec
    alive = true
    rec.startRecording()
    val rate = rec.sampleRate
    thread = Thread({
      val buf = ShortArray(1024)
      while (alive) {
        val n = rec.read(buf, 0, buf.size)
        if (n > 0) stream.feed(buf, n, rate)
      }
    }, "studio-tuner").apply { start() }
  }

  fun stop() {
    alive = false
    thread?.join(500)
    thread = null
    record?.let {
      try {
        it.stop()
      } catch (_: Exception) {
      }
      it.release()
    }
    record = null
  }
}
