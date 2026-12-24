package expo.modules.musicastudio

import android.content.Context
import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.net.Uri
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.ShortBuffer
import java.nio.channels.FileChannel
import kotlin.math.PI
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.min
import kotlin.math.sin

class StudioException(message: String) : Exception(message)

/** Streaming windowed-sinc resampler for one channel (low-pass filtered, no aliasing). */
class Resampler(inRate: Int, outRate: Int, private val emit: (Float) -> Unit) {
  private val ratio = inRate.toDouble() / outRate
  private val cutoff = min(1.0, outRate.toDouble() / inRate) * 0.95
  private val radius = ceil(12 / cutoff).toInt()
  private val passthrough = inRate == outRate
  private var buf = FloatArray(1 shl 15)
  private var bufStart = 0L
  private var len = 0
  private var nextOut = 0L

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
      var acc = 0.0
      for (i in (c - radius + 1)..(c + radius)) {
        val k = (i - bufStart).toInt()
        if (k < 0) continue
        val d = center - i
        val x = d * cutoff
        val sinc = if (x == 0.0) 1.0 else sin(PI * x) / (PI * x)
        val w = 0.5 + 0.5 * cos(PI * d / radius)
        acc += buf[k] * cutoff * sinc * w
      }
      emit(acc.toFloat())
      nextOut++
    }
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

/** A growable FIFO of floats without boxing. */
class FloatQueue {
  private var buf = FloatArray(4096)
  private var head = 0
  private var tail = 0
  val size: Int get() = tail - head

  fun add(x: Float) {
    if (tail == buf.size) {
      if (head > buf.size / 2) {
        System.arraycopy(buf, head, buf, 0, size)
        tail -= head
        head = 0
      } else buf = buf.copyOf(buf.size * 2)
    }
    buf[tail++] = x
  }

  fun take(): Float {
    val x = buf[head++]
    if (head == tail) {
      head = 0
      tail = 0
    }
    return x
  }
}

/** 16-bit interleaved PCM in a memory-mapped file (off the Java heap). */
class PcmFile(val file: File, val rate: Int, val channels: Int) {
  private val raf = RandomAccessFile(file, "r")
  val samples: ShortBuffer = raf.channel.map(FileChannel.MapMode.READ_ONLY, 0, raf.length())
    .order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
  val frames: Int get() = samples.limit() / channels

  fun get(frame: Int, channel: Int): Float =
    if (frame < 0 || frame >= frames) 0f else samples.get(frame * channels + channel) / 32768f

  fun close() {
    raf.close()
  }
}

object AudioIO {
  private fun extractor(context: Context, uri: Uri): Pair<MediaExtractor, MediaFormat> {
    val ex = MediaExtractor()
    if (uri.scheme == "content") ex.setDataSource(context, uri, null)
    else ex.setDataSource(uri.path ?: throw StudioException("Bad file"))
    for (i in 0 until ex.trackCount) {
      val f = ex.getTrackFormat(i)
      if (f.getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true) {
        ex.selectTrack(i)
        return ex to f
      }
    }
    ex.release()
    throw StudioException("No audio track")
  }

  /**
   * Decodes a file, resampled to [rate] with [channels] (1 or 2; mono is duplicated, extra channels
   * dropped), calling [sink] with each interleaved float frame. Returns the frame count.
   */
  fun decode(context: Context, uri: Uri, rate: Int, channels: Int, sink: (FloatArray) -> Unit): Long {
    val (ex, fmt) = extractor(context, uri)
    val dec = MediaCodec.createDecoderByType(fmt.getString(MediaFormat.KEY_MIME)!!)
    var frames = 0L
    try {
      dec.configure(fmt, null, null, 0)
      dec.start()
      var inRate = fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE)
      var inChannels = fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
      var isFloat = false
      val frame = FloatArray(channels)
      // One resampler per output channel; they advance together, so collect per channel and emit frames.
      val pending = Array(channels) { FloatQueue() }
      fun makeResamplers() = Array(channels) { c -> Resampler(inRate, rate) { pending[c].add(it) } }
      var resamplers = makeResamplers()
      fun flushFrames() {
        while (pending.all { it.size > 0 }) {
          for (c in 0 until channels) frame[c] = pending[c].take()
          sink(frame)
          frames++
        }
      }
      val info = MediaCodec.BufferInfo()
      var inputDone = false
      var outputDone = false
      var idle = 0
      while (!outputDone) {
        if (!inputDone) {
          val i = dec.dequeueInputBuffer(10_000)
          if (i >= 0) {
            val buf = dec.getInputBuffer(i)!!
            val n = ex.readSampleData(buf, 0)
            if (n < 0) {
              dec.queueInputBuffer(i, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
              inputDone = true
            } else {
              dec.queueInputBuffer(i, 0, n, ex.sampleTime, 0)
              ex.advance()
            }
          }
        }
        val o = dec.dequeueOutputBuffer(info, 10_000)
        when {
          o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
            val of = dec.outputFormat
            inRate = of.getInteger(MediaFormat.KEY_SAMPLE_RATE)
            inChannels = of.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
            isFloat = of.containsKey(MediaFormat.KEY_PCM_ENCODING) &&
              of.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_FLOAT
            resamplers = makeResamplers()
          }
          o >= 0 -> {
            idle = 0
            val buf = dec.getOutputBuffer(o)!!
            buf.position(info.offset)
            buf.limit(info.offset + info.size)
            buf.order(ByteOrder.nativeOrder())
            val n = info.size / ((if (isFloat) 4 else 2) * inChannels)
            for (f in 0 until n) {
              var l = 0f
              var r = 0f
              for (c in 0 until inChannels) {
                val v = if (isFloat) buf.getFloat() else buf.getShort() / 32768f
                if (c == 0) l = v
                if (c == 1) r = v
              }
              if (inChannels == 1) r = l
              if (channels == 1) resamplers[0].push(if (inChannels == 1) l else (l + r) / 2)
              else {
                resamplers[0].push(l)
                resamplers[1].push(r)
              }
            }
            flushFrames()
            dec.releaseOutputBuffer(o, false)
            if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outputDone = true
          }
          inputDone && ++idle > 200 -> outputDone = true
        }
      }
      resamplers.forEach { it.flush() }
      flushFrames()
    } finally {
      try {
        dec.stop()
      } catch (_: Exception) {
      }
      dec.release()
      ex.release()
    }
    return frames
  }

  /**
   * Stereo stems decoded once into the cache and reused while the file is unchanged, so singing a
   * song again, and mixing the take right after singing, don't decode it again.
   */
  fun cachedPcm(context: Context, uri: Uri, name: String, rate: Int): PcmFile {
    val out = File(context.cacheDir, "$name.pcm")
    val stamp = File(context.cacheDir, "$name.key")
    val src = uri.path?.let { File(it) }
    val key = "$uri|${src?.length()}|${src?.lastModified()}|$rate"
    if (uri.scheme == "file" && out.exists() && stamp.exists() && stamp.readText() == key) return PcmFile(out, rate, 2)
    stamp.delete()
    val pcm = decodeToPcm(context, uri, out, rate, 2)
    if (uri.scheme == "file") stamp.writeText(key)
    return pcm
  }

  /** Decodes to a 16-bit interleaved PCM file at [rate] / [channels]. */
  fun decodeToPcm(context: Context, uri: Uri, out: File, rate: Int, channels: Int): PcmFile {
    BufferedOutputStream(FileOutputStream(out), 1 shl 16).use { os ->
      val bytes = ByteArray(2 * channels)
      decode(context, uri, rate, channels) { frame ->
        for (c in 0 until channels) {
          val s = (frame[c].coerceIn(-1f, 1f) * 32767f).toInt()
          bytes[2 * c] = (s and 0xff).toByte()
          bytes[2 * c + 1] = ((s shr 8) and 0xff).toByte()
        }
        os.write(bytes)
      }
    }
    return PcmFile(out, rate, channels)
  }

  /** Mono samples in [data][0, size): the buffer is sized upfront, so it is not trimmed by a copy. */
  class MonoPcm(val data: FloatArray, val size: Int)

  /**
   * Whole file as mono float at [rate] (for pitch tracking). The buffer is sized from the track
   * duration (plus a second of slack) so it isn't grown by doubling, which peaked at about 2x.
   */
  fun decodeMono(context: Context, uri: Uri, rate: Int): MonoPcm {
    val durationUs = try {
      val (ex, fmt) = extractor(context, uri)
      ex.release()
      if (fmt.containsKey(MediaFormat.KEY_DURATION)) fmt.getLong(MediaFormat.KEY_DURATION) else 0L
    } catch (_: Exception) {
      0L
    }
    val cap = rate.toLong() * 60 * 60
    val estimate = if (durationUs > 0) durationUs * rate / 1_000_000L + rate else 0L
    var out = FloatArray(if (estimate in 1..cap) estimate.toInt() else 1 shl 20)
    var n = 0
    decode(context, uri, rate, 1) { frame ->
      if (n == out.size) out = out.copyOf(out.size + maxOf(rate * 10, out.size / 4))
      out[n++] = frame[0]
    }
    return MonoPcm(out, n)
  }
}

/** Streams interleaved float frames into an AAC (.m4a) file. */
class AacWriter(private val out: File, private val rate: Int, private val channels: Int, bitrate: Int) {
  private val codec: MediaCodec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
  private val muxer = MediaMuxer(out.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
  private var track = -1
  private var muxing = false
  private val info = MediaCodec.BufferInfo()
  private var framesIn = 0L
  private var framesOut = 0L
  private val pending = ByteBuffer.allocate(1 shl 16).order(ByteOrder.LITTLE_ENDIAN)
  private var closed = false

  init {
    val format = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_AAC, rate, channels).apply {
      setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
      setInteger(MediaFormat.KEY_BIT_RATE, bitrate)
      setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 1 shl 16)
    }
    codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
    codec.start()
  }

  /** Appends one interleaved frame ([channels] floats). */
  fun writeFrame(frame: FloatArray) {
    if (pending.remaining() < 2 * channels) feed(false)
    for (c in 0 until channels) pending.putShort((frame[c].coerceIn(-1f, 1f) * 32767f).toInt().toShort())
  }

  /** Appends [n] mono/interleaved 16-bit samples. */
  fun writeShorts(data: ShortArray, n: Int) {
    for (i in 0 until n) {
      if (pending.remaining() < 2) feed(false)
      pending.putShort(data[i])
    }
  }

  private fun feed(end: Boolean) {
    pending.flip()
    while (pending.hasRemaining() || end) {
      val idx = codec.dequeueInputBuffer(10_000)
      if (idx >= 0) {
        val buf = codec.getInputBuffer(idx)!!
        buf.clear()
        val frameBytes = 2 * channels
        val n = min(buf.remaining(), pending.remaining()) / frameBytes * frameBytes
        val pts = framesIn * 1_000_000L / rate
        if (n == 0 && end) {
          codec.queueInputBuffer(idx, 0, 0, pts, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
          break
        }
        val slice = pending.duplicate()
        slice.limit(pending.position() + n)
        buf.put(slice)
        pending.position(pending.position() + n)
        codec.queueInputBuffer(idx, 0, n, pts, 0)
        framesIn += n / frameBytes
      }
      drain(false)
    }
    pending.compact()
  }

  private fun drain(untilEnd: Boolean) {
    while (true) {
      val o = codec.dequeueOutputBuffer(info, if (untilEnd) 10_000 else 0)
      when {
        o == MediaCodec.INFO_TRY_AGAIN_LATER -> if (!untilEnd) return
        o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
          track = muxer.addTrack(codec.outputFormat)
          muxer.start()
          muxing = true
        }
        o >= 0 -> {
          val buf = codec.getOutputBuffer(o)!!
          val config = info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0
          if (!config && info.size > 0 && muxing) {
            buf.position(info.offset)
            buf.limit(info.offset + info.size)
            // Some encoders stamp a frame earlier than the one before, which the muxer rejects
            // (and the whole file is lost); AAC-LC frames are 1024 samples, so count them.
            info.presentationTimeUs = framesOut * 1024L * 1_000_000L / rate
            framesOut++
            muxer.writeSampleData(track, buf, info)
          }
          codec.releaseOutputBuffer(o, false)
          if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return
        }
      }
    }
  }

  val durationSec: Double get() = framesIn.toDouble() / rate

  fun close() {
    if (closed) return
    closed = true
    try {
      feed(true)
      drain(true)
    } finally {
      try {
        codec.stop()
      } catch (_: Exception) {
      }
      codec.release()
      try {
        if (muxing) muxer.stop()
      } catch (_: Exception) {
      }
      muxer.release()
    }
    if (out.length() == 0L) throw StudioException("Nothing was written")
  }
}

/** YIN pitch detection (de Cheveigné & Kawahara), for singing. */
object Yin {
  fun pitch(x: FloatArray, offset: Int, n: Int, rate: Int, threshold: Float = 0.15f): Float {
    val w = n / 2
    val tauMin = maxOf(2, rate / 1100)
    val tauMax = minOf(w - 2, rate / 70)
    if (tauMax <= tauMin) return 0f
    var energy = 0f
    for (i in 0 until n) energy += x[offset + i] * x[offset + i]
    if (kotlin.math.sqrt(energy / n) < 0.01f) return 0f
    val d = FloatArray(tauMax + 2)
    for (tau in 1..tauMax + 1) {
      var s = 0f
      for (j in 0 until w) {
        val diff = x[offset + j] - x[offset + j + tau]
        s += diff * diff
      }
      d[tau] = s
    }
    val cmnd = FloatArray(tauMax + 2) { 1f }
    var running = 0f
    for (tau in 1..tauMax + 1) {
      running += d[tau]
      cmnd[tau] = if (running > 0) d[tau] * tau / running else 1f
    }
    var tau = tauMin
    while (tau <= tauMax) {
      if (cmnd[tau] < threshold) {
        while (tau + 1 <= tauMax && cmnd[tau + 1] < cmnd[tau]) tau++
        break
      }
      tau++
    }
    if (tau > tauMax) return 0f
    val a = cmnd[tau - 1]
    val b = cmnd[tau]
    val c = cmnd[tau + 1]
    val denom = a + c - 2 * b
    val shift = if (denom != 0f) (a - c) / (2 * denom) else 0f
    val period = tau + shift.coerceIn(-1f, 1f)
    return if (period > 0) rate / period else 0f
  }

  fun track(x: FloatArray, rate: Int, hop: Int, window: Int = 1024, size: Int = x.size): DoubleArray {
    if (size < window) return DoubleArray(0)
    val out = DoubleArray((size - window) / hop + 1)
    var start = 0
    var i = 0
    while (start + window <= size) {
      out[i++] = pitch(x, start, window, rate).toDouble()
      start += hop
    }
    return out
  }
}

/** Echo (feedback delay) and reverb (Freeverb-style) for a mono voice. */
class VoiceFx(rate: Int) {
  var echo = 0f
  var reverb = 0f

  private val delayLine = FloatArray((rate * 0.28).toInt())
  private var delayPos = 0
  private var delayLp = 0f

  private val scale = rate / 44100f
  private val combs = intArrayOf(1116, 1188, 1277, 1356).map { Comb((it * scale).toInt()) }
  private val allpasses = intArrayOf(556, 441).map { Allpass((it * scale).toInt()) }

  private class Comb(size: Int) {
    val buf = FloatArray(size)
    var pos = 0
    var store = 0f
    fun process(x: Float): Float {
      val y = buf[pos]
      store = y * 0.7f + store * 0.3f
      buf[pos] = x + store * 0.84f
      pos = (pos + 1) % buf.size
      return y
    }
  }

  private class Allpass(size: Int) {
    val buf = FloatArray(size)
    var pos = 0
    fun process(x: Float): Float {
      val b = buf[pos]
      val y = -x + b
      buf[pos] = x + b * 0.5f
      pos = (pos + 1) % buf.size
      return y
    }
  }

  fun process(x: Float): Float {
    var y = x
    if (echo > 0f) {
      val d = delayLine[delayPos]
      delayLp = d * 0.6f + delayLp * 0.4f
      delayLine[delayPos] = x + delayLp * echo * 0.55f
      delayPos = (delayPos + 1) % delayLine.size
      y += d * echo * 0.45f
    }
    if (reverb > 0f) {
      val input = y * 0.05f
      var r = 0f
      for (c in combs) r += c.process(input)
      for (a in allpasses) r = a.process(r)
      y = y * (1 - reverb * 0.3f) + r * reverb * 1.6f
    }
    return y
  }
}
