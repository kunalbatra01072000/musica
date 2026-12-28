package expo.modules.musicastudio

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import android.net.Uri
import java.io.BufferedOutputStream
import java.io.DataOutputStream
import java.io.File
import java.io.FileOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import kotlin.math.PI
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Chords for Guitar mode (src/guitar/analyze.ts). A constant-Q spectrogram like librosa.cqt
 * (144 bins, 24 per octave from C1, hop 2048 at 22.05 kHz: BTC's front end), then either the BTC
 * chord model (ONNX, 25 classes: 12 major, 12 minor, no chord) or, without the model, a 12-bin
 * chroma for the template fallback. Writes frames × classes float32 (little endian) to `out`.
 * Mirrors ChordAnalyzer.swift; the reference is the Phase 0 script in the plan.
 */
object ChordAnalyzer {
  const val RATE = 22050
  const val HOP = 2048
  const val BINS = 144
  const val BPO = 24
  private const val OCTAVES = BINS / BPO
  private const val FMIN = 32.70319566257483 // C1
  /** BTC's training statistics of the log-CQT. */
  private const val MEAN = -2.2279364109039306f
  private const val STD = 1.719106559064301f
  /** Frames per BTC window. */
  private const val T = 108
  private const val CLASSES = 25

  class Result(val frames: Int, val classes: Int)

  /** Half-band low-pass (63 taps, Blackman-windowed sinc) used to halve the rate per octave. */
  private val halfband: FloatArray = run {
    val n = 63
    val h = DoubleArray(n) { i ->
      val k = i - (n - 1) / 2.0
      val sinc = if (k == 0.0) 1.0 else sin(PI * k / 2) / (PI * k / 2)
      val w = 0.42 - 0.5 * cos(2 * PI * i / (n - 1)) + 0.08 * cos(4 * PI * i / (n - 1))
      sinc / 2 * w
    }
    val s = h.sum()
    FloatArray(n) { (h[it] / s).toFloat() }
  }

  private fun decimate(x: FloatArray): FloatArray {
    val h = halfband
    val d = h.size / 2
    val out = FloatArray((x.size + 1) / 2)
    for (m in out.indices) {
      // y[n] = sum h[k] x[n + d - k] (zero-phase), taken at even n
      val n = 2 * m + d
      var s = 0f
      for (k in h.indices) {
        val i = n - k
        if (i >= 0 && i < x.size) s += h[k] * x[i]
      }
      out[m] = s
    }
    return out
  }

  /** log |CQT| per frame, row-major [frames × 144], low bins first. */
  fun cqt(y: FloatArray, cancelled: () -> Boolean = { false }): Pair<FloatArray, Int> {
    val frames = 1 + y.size / HOP
    val out = FloatArray(frames * BINS)
    val q = 1.0 / (2.0.pow(1.0 / BPO) - 1)
    var x = y
    var sr = RATE.toDouble()
    var hop = HOP
    for (level in 0 until OCTAVES) {
      val lo = BINS - (level + 1) * BPO
      // librosa scales each halving of the rate by sqrt(2).
      val gain = level * ln(2.0) / 2
      for (b in 0 until BPO) {
        if (cancelled()) throw StudioException("Cancelled")
        val f = FMIN * 2.0.pow((lo + b).toDouble() / BPO)
        val n = ceil(q * sr / f).toInt()
        val re = FloatArray(n)
        val im = FloatArray(n)
        var l1 = 0.0
        for (j in 0 until n) {
          val w = 0.5 - 0.5 * cos(2 * PI * j / (n - 1))
          val t = j - (n - 1) / 2.0
          val ph = 2 * PI * f * t / sr
          re[j] = (w * cos(ph)).toFloat()
          im[j] = (w * sin(ph)).toFloat()
          l1 += w
        }
        val scale = sqrt(n.toDouble()) / l1
        val half = n / 2
        for (fr in 0 until frames) {
          val start = fr * hop - half
          var sr0 = 0f
          var si0 = 0f
          val j0 = max(0, -start)
          val j1 = minOf(n, x.size - start)
          for (j in j0 until j1) {
            val v = x[start + j]
            sr0 += v * re[j]
            si0 += v * im[j]
          }
          val mag = sqrt((sr0 * sr0 + si0 * si0).toDouble()) * scale
          out[fr * BINS + lo + b] = (ln(mag + 1e-6) + gain).toFloat()
        }
      }
      if (level < OCTAVES - 1) {
        x = decimate(x)
        sr /= 2
        hop /= 2
      }
    }
    return out to frames
  }

  fun run(
    context: Context,
    input: Uri,
    out: File,
    model: File?,
    cancelled: () -> Boolean,
    progress: (Double) -> Unit,
  ): Result {
    val pcm = AudioIO.decodeMono(context, input, RATE)
    val y = if (pcm.size == pcm.data.size) pcm.data else pcm.data.copyOf(pcm.size)
    if (y.isEmpty()) throw StudioException("No audio found")
    progress(0.1)
    val (logC, frames) = cqt(y, cancelled)
    progress(0.6)
    out.parentFile?.mkdirs()
    if (model == null || !model.exists()) {
      // Fallback: chroma (12 pitch classes) from the CQT magnitudes.
      val chroma = FloatArray(frames * 12)
      for (fr in 0 until frames) {
        for (b in 0 until BINS) {
          val pc = b / 2 % 12
          chroma[fr * 12 + pc] += exp(logC[fr * BINS + b].toDouble()).toFloat()
        }
      }
      write(out, chroma)
      progress(1.0)
      return Result(frames, 12)
    }
    val env = OrtEnvironment.getEnvironment()
    val opts = OrtSession.SessionOptions().apply {
      setIntraOpNumThreads((Runtime.getRuntime().availableProcessors() / 2).coerceIn(1, 4))
    }
    val probs = FloatArray(frames * CLASSES)
    env.createSession(model.absolutePath, opts).use { session ->
      val window = FloatArray(T * BINS)
      var start = 0
      while (start < frames) {
        if (cancelled()) throw StudioException("Cancelled")
        java.util.Arrays.fill(window, 0f)
        val len = minOf(T, frames - start)
        for (i in 0 until len) {
          for (b in 0 until BINS) window[i * BINS + b] = (logC[(start + i) * BINS + b] - MEAN) / STD
        }
        OnnxTensor.createTensor(env, FloatBuffer.wrap(window), longArrayOf(1, T.toLong(), BINS.toLong())).use { t ->
          session.run(mapOf("cqt" to t)).use { res ->
            val lg = (res.get(0) as OnnxTensor).floatBuffer
            for (i in 0 until len) {
              var mx = Float.NEGATIVE_INFINITY
              for (c in 0 until CLASSES) mx = max(mx, lg.get(i * CLASSES + c))
              var sum = 0.0
              for (c in 0 until CLASSES) {
                val e = exp((lg.get(i * CLASSES + c) - mx).toDouble())
                probs[(start + i) * CLASSES + c] = e.toFloat()
                sum += e
              }
              for (c in 0 until CLASSES) probs[(start + i) * CLASSES + c] = (probs[(start + i) * CLASSES + c] / sum).toFloat()
            }
          }
        }
        start += T
        progress(0.6 + 0.4 * minOf(1.0, start.toDouble() / frames))
      }
    }
    write(out, probs)
    return Result(frames, CLASSES)
  }

  private fun write(out: File, data: FloatArray) {
    val buf = ByteBuffer.allocate(data.size * 4).order(ByteOrder.LITTLE_ENDIAN)
    buf.asFloatBuffer().put(data)
    DataOutputStream(BufferedOutputStream(FileOutputStream(out))).use { it.write(buf.array()) }
  }
}
