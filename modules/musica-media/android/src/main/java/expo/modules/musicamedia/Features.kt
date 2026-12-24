package expo.modules.musicamedia

import java.io.BufferedOutputStream
import java.io.DataOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.nio.channels.FileChannel
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.ln1p
import kotlin.math.log10
import kotlin.math.log2
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * The per-frame measurements behind remix analysis (src/remix/analyze.ts extractFeatures, which
 * this mirrors exactly): spectral flux, low-band flux, 12 timbre bands and RMS every 256 samples,
 * and chroma every 2048, from 16 kHz mono float PCM. The JS side does the rest.
 *
 * The PCM file is memory-mapped and read in place (no heap copy of the decoded song), so long
 * tracks and mixes don't risk an OOM on low-memory phones.
 *
 * Output (little-endian): int32 samples, int32 n, int32 n2, then float32 flux[n], low[n],
 * bands[n·12], rms[n], chroma[n2·12], weight[n2].
 */
object Features {
  private const val RATE = 16000
  private const val HOP = 256
  private const val NFFT = 1024
  private const val CHROMA_N = 4096
  private const val CHROMA_HOP = 2048
  private const val N_BANDS = 12

  private class Fft(val n: Int) {
    val cos = DoubleArray(n / 2) { kotlin.math.cos(-2 * PI * it / n) }
    val sin = DoubleArray(n / 2) { kotlin.math.sin(-2 * PI * it / n) }
    val rev = IntArray(n).also { r ->
      val bits = log2(n.toDouble()).roundToInt()
      for (i in 0 until n) {
        var x = 0
        for (b in 0 until bits) x = x or (((i shr b) and 1) shl (bits - 1 - b))
        r[i] = x
      }
    }
    val window = DoubleArray(n) { 0.5 - 0.5 * kotlin.math.cos(2 * PI * it / n) }
    val re = DoubleArray(n)
    val im = DoubleArray(n)

    fun magnitudes(pcm: FloatBuffer, len: Int, centre: Int, out: DoubleArray) {
      val start = centre - n / 2
      im.fill(0.0)
      for (i in 0 until n) {
        val s = start + i
        re[rev[i]] = if (s >= 0 && s < len) pcm.get(s) * window[i] else 0.0
      }
      var size = 2
      while (size <= n) {
        val half = size shr 1
        val step = n / size
        var i = 0
        while (i < n) {
          for (j in 0 until half) {
            val k = j * step
            val a = i + j
            val b = a + half
            val tr = re[b] * cos[k] - im[b] * sin[k]
            val ti = re[b] * sin[k] + im[b] * cos[k]
            re[b] = re[a] - tr
            im[b] = im[a] - ti
            re[a] = re[a] + tr
            im[a] = im[a] + ti
          }
          i += size
        }
        size = size shl 1
      }
      for (k in 0..n / 2) out[k] = sqrt(re[k] * re[k] + im[k] * im[k])
    }
  }

  fun extract(pcmFile: File, out: File): Int {
    return RandomAccessFile(pcmFile, "r").use { raf ->
      val ch = raf.channel
      val pcm = ch.map(FileChannel.MapMode.READ_ONLY, 0, ch.size()).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer()
      extract(pcm, out)
    }
  }

  private fun extract(pcm: FloatBuffer, out: File): Int {
    val size = pcm.limit()

    // Frame features.
    val n = size / HOP + 1
    val bins = NFFT / 2 + 1
    val binHz = RATE.toDouble() / NFFT
    val lowBins = (160 / binHz).roundToInt()
    val edges = IntArray(N_BANDS + 1) { maxOf(1, ((40 * (8000.0 / 40).pow(it.toDouble() / N_BANDS)) / binHz).roundToInt()) }
    val fft = Fft(NFFT)
    val mag = DoubleArray(bins)
    val log = DoubleArray(bins)
    val prev = DoubleArray(bins)
    val flux = FloatArray(n)
    val low = FloatArray(n)
    val bands = FloatArray(n * N_BANDS)
    val rms = FloatArray(n)
    for (f in 0 until n) {
      fft.magnitudes(pcm, size, f * HOP, mag)
      var fl = 0.0
      var lo = 0.0
      for (k in 1 until bins) {
        val v = ln1p(10 * mag[k])
        log[k] = v
        val d = v - prev[k]
        if (d > 0) {
          fl += d
          if (k <= lowBins) lo += d
        }
      }
      if (f > 0) {
        flux[f] = fl.toFloat()
        low[f] = lo.toFloat()
      }
      System.arraycopy(log, 0, prev, 0, bins)
      for (b in 0 until N_BANDS) {
        var e = 0.0
        for (k in edges[b] until minOf(bins, edges[b + 1])) e += mag[k] * mag[k]
        bands[f * N_BANDS + b] = log10(1e-9 + e).toFloat()
      }
      var s = 0.0
      val o = f * HOP
      val m = minOf(HOP, size - o)
      for (i in 0 until m) {
        val x = pcm.get(o + i).toDouble()
        s += x * x
      }
      rms[f] = if (m > 0) sqrt(s / m).toFloat() else 0f
    }

    // Chroma.
    val n2 = size / CHROMA_HOP + 1
    val cBins = CHROMA_N / 2 + 1
    val cHz = RATE.toDouble() / CHROMA_N
    val kLo = kotlin.math.ceil(60 / cHz).toInt()
    val kHi = kotlin.math.floor(2100 / cHz).toInt()
    val pcOf = IntArray(cBins) { -1 }
    val wOf = DoubleArray(cBins)
    for (k in kLo..kHi) {
      val p = 69 + 12 * log2(k * cHz / 440)
      val r = Math.round(p)
      pcOf[k] = (((r % 12) + 12) % 12).toInt()
      wOf[k] = cos(PI * (p - r)).pow(2)
    }
    val cfft = Fft(CHROMA_N)
    val cmag = DoubleArray(cBins)
    val chroma = FloatArray(n2 * 12)
    val weight = FloatArray(n2)
    val acc = DoubleArray(12)
    for (f in 0 until n2) {
      cfft.magnitudes(pcm, size, f * CHROMA_HOP, cmag)
      acc.fill(0.0)
      var total = 0.0
      for (k in kLo..kHi) {
        val v = sqrt(cmag[k]) * wOf[k]
        acc[pcOf[k]] += v
        total += v
      }
      weight[f] = total.toFloat()
      for (c in 0 until 12) chroma[f * 12 + c] = (if (total > 0) acc[c] / total else acc[c]).toFloat()
    }

    DataOutputStream(BufferedOutputStream(FileOutputStream(out), 1 shl 16)).use { os ->
      val header = ByteBuffer.allocate(12).order(ByteOrder.LITTLE_ENDIAN)
      header.putInt(size).putInt(n).putInt(n2)
      os.write(header.array())
      val buf = ByteBuffer.allocate(4 * 4096).order(ByteOrder.LITTLE_ENDIAN)
      fun put(a: FloatArray) {
        var i = 0
        while (i < a.size) {
          buf.clear()
          val m = minOf(4096, a.size - i)
          for (j in 0 until m) buf.putFloat(a[i + j])
          os.write(buf.array(), 0, m * 4)
          i += m
        }
      }
      put(flux)
      put(low)
      put(bands)
      put(rms)
      put(chroma)
      put(weight)
    }
    return size
  }
}
