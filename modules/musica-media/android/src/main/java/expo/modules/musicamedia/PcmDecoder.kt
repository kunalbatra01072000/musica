package expo.modules.musicamedia

import android.content.Context
import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.PI
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.min
import kotlin.math.sin

/** Writes 16 kHz mono samples as raw float32 LE ("f32") or a 16-bit PCM WAV ("wav"). */
private class SampleWriter(private val file: File, private val wav: Boolean) {
  private val out = BufferedOutputStream(FileOutputStream(file), 1 shl 16)
  private val scratch = ByteBuffer.allocate(4).order(ByteOrder.LITTLE_ENDIAN)
  var count = 0L
    private set

  init {
    if (wav) out.write(ByteArray(44))
  }

  fun write(x: Float) {
    scratch.clear()
    if (wav) {
      val v = (x.coerceIn(-1f, 1f) * 32767f).toInt().toShort()
      scratch.putShort(v)
      out.write(scratch.array(), 0, 2)
    } else {
      scratch.putFloat(x)
      out.write(scratch.array(), 0, 4)
    }
    count++
  }

  fun close() {
    out.close()
    if (!wav) return
    val data = (count * 2).toInt()
    val h = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
    h.put("RIFF".toByteArray()).putInt(36 + data).put("WAVE".toByteArray())
    h.put("fmt ".toByteArray()).putInt(16).putShort(1).putShort(1)
      .putInt(PcmDecoder.OUT_RATE).putInt(PcmDecoder.OUT_RATE * 2).putShort(2).putShort(16)
    h.put("data".toByteArray()).putInt(data)
    RandomAccessFile(file, "rw").use { it.seek(0); it.write(h.array()) }
  }
}

/** Streaming windowed-sinc resampler (low-pass filtered, so no aliasing when downsampling). */
private class Resampler(inRate: Int, private val outRate: Int, private val emit: (Float) -> Unit) {
  private val ratio = inRate.toDouble() / outRate
  private val cutoff = min(1.0, outRate.toDouble() / inRate) * 0.95
  private val radius = ceil(12 / cutoff).toInt()
  private val passthrough = inRate == outRate
  private var buf = FloatArray(1 shl 15)
  private var bufStart = 0L
  private var len = 0
  private var nextOut = 0L

  /**
   * The kernel precomputed for PHASES fractional offsets (row p, tap j: distance d = p/PHASES +
   * radius − 1 − j): whole songs need millions of output samples × 2·radius taps.
   */
  private val table: Array<FloatArray> = if (passthrough) emptyArray() else Array(PHASES + 1) { p ->
    FloatArray(2 * radius) { j ->
      val d = p.toDouble() / PHASES + radius - 1 - j
      val x = d * cutoff
      val sinc = if (x == 0.0) 1.0 else sin(PI * x) / (PI * x)
      val w = 0.5 + 0.5 * cos(PI * d / radius)
      (cutoff * sinc * w).toFloat()
    }
  }

  fun push(x: Float) {
    if (passthrough) return emit(x)
    if (len == buf.size) compact()
    buf[len++] = x
    drain()
  }

  fun flush() {
    if (passthrough) return
    repeat(radius + 1) { push(0f) }
  }

  private fun drain() {
    while (true) {
      val center = nextOut * ratio
      val c = floor(center).toLong()
      if (c + radius >= bufStart + len) return
      val k = table[((center - c) * PHASES + 0.5).toInt()]
      var acc = 0.0
      val first = c - radius + 1
      for (j in 0 until 2 * radius) {
        val idx = (first + j - bufStart).toInt()
        if (idx < 0) continue
        acc += buf[idx] * k[j]
      }
      emit(acc.toFloat())
      nextOut++
    }
  }

  companion object {
    private const val PHASES = 256
  }

  private fun compact() {
    val keepFrom = (floor(nextOut * ratio).toLong() - radius - 1).coerceAtLeast(bufStart)
    val drop = (keepFrom - bufStart).toInt()
    if (drop <= 0) {
      buf = buf.copyOf(buf.size * 2)
      return
    }
    System.arraycopy(buf, drop, buf, 0, len - drop)
    len -= drop
    bufStart = keepFrom
  }
}

object PcmDecoder {
  const val OUT_RATE = 16000

  /**
   * Decodes [startSec, startSec + durationSec) of an audio file (durationSec <= 0: to the end) to
   * 16 kHz mono and writes it to [out]. Returns the number of samples written.
   */
  fun decode(context: Context, uri: Uri, out: File, startSec: Double, durationSec: Double, format: String): Long {
    val extractor = MediaExtractor()
    if (uri.scheme == "content") extractor.setDataSource(context, uri, null)
    else extractor.setDataSource(uri.path ?: throw IllegalArgumentException("Bad uri"))
    var codec: MediaCodec? = null
    val writer = SampleWriter(out, format == "wav")
    try {
      var trackFormat: MediaFormat? = null
      for (i in 0 until extractor.trackCount) {
        val f = extractor.getTrackFormat(i)
        if (f.getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true) {
          extractor.selectTrack(i)
          trackFormat = f
          break
        }
      }
      val fmt = trackFormat ?: throw IllegalArgumentException("No audio track")
      val startUs = (startSec.coerceAtLeast(0.0) * 1e6).toLong()
      val endUs = if (durationSec > 0) startUs + (durationSec * 1e6).toLong() else Long.MAX_VALUE
      if (startUs > 0) extractor.seekTo(startUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)

      val dec = MediaCodec.createDecoderByType(fmt.getString(MediaFormat.KEY_MIME)!!)
      codec = dec
      dec.configure(fmt, null, null, 0)
      dec.start()

      var rate = fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE)
      var channels = fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
      var isFloat = false
      var resampler = Resampler(rate, OUT_RATE) { writer.write(it) }
      val info = MediaCodec.BufferInfo()
      var inputDone = false
      var outputDone = false
      var idle = 0

      while (!outputDone) {
        if (!inputDone) {
          val inIdx = dec.dequeueInputBuffer(10_000)
          if (inIdx >= 0) {
            val buf = dec.getInputBuffer(inIdx)!!
            val size = extractor.readSampleData(buf, 0)
            val t = extractor.sampleTime
            // (no "+ 200 ms" when decoding to the end: Long.MAX_VALUE would overflow)
            if (size < 0 || (durationSec > 0 && t > endUs + 200_000)) {
              dec.queueInputBuffer(inIdx, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
              inputDone = true
            } else {
              dec.queueInputBuffer(inIdx, 0, size, t, 0)
              extractor.advance()
            }
          }
        }
        val outIdx = dec.dequeueOutputBuffer(info, 10_000)
        when {
          outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
            val of = dec.outputFormat
            rate = of.getInteger(MediaFormat.KEY_SAMPLE_RATE)
            channels = of.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
            isFloat = of.containsKey(MediaFormat.KEY_PCM_ENCODING) &&
              of.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_FLOAT
            resampler = Resampler(rate, OUT_RATE) { writer.write(it) }
          }
          outIdx >= 0 -> {
            idle = 0
            val buf = dec.getOutputBuffer(outIdx)!!
            buf.position(info.offset)
            buf.limit(info.offset + info.size)
            buf.order(ByteOrder.nativeOrder())
            val bytesPerSample = if (isFloat) 4 else 2
            val frames = info.size / (bytesPerSample * channels)
            for (f in 0 until frames) {
              var sum = 0f
              for (c in 0 until channels) sum += if (isFloat) buf.getFloat() else buf.getShort() / 32768f
              val t = info.presentationTimeUs + f * 1_000_000L / rate
              if (t >= startUs && t < endUs) resampler.push(sum / channels)
            }
            dec.releaseOutputBuffer(outIdx, false)
            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0 || info.presentationTimeUs > endUs)
              outputDone = true
          }
          // Safety net for decoders that never signal end of stream.
          inputDone && ++idle > 200 -> outputDone = true
        }
      }
      resampler.flush()
    } finally {
      writer.close()
      try {
        codec?.stop()
      } catch (_: Exception) {
      }
      codec?.release()
      extractor.release()
    }
    return writer.count
  }
}
