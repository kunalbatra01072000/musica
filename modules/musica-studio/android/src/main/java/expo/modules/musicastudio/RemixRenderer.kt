package expo.modules.musicastudio

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tan

/**
 * Renders a remix plan (src/remix/plan.ts) offline: each clip is time-stretched / key-shifted with
 * WSOLA (grain centres sit exactly on the planned timeline, so beats of overlapping songs stay
 * locked), shaped by its automation (volume, bass, high/low-pass, echo send), summed with the
 * risers and impacts, limited and encoded to AAC. Mirrors RemixRenderer.swift.
 */
object RemixRenderer {
  const val RATE = 44100

  class Lane(json: JSONArray?, private val log: Boolean, private val fallback: Double) {
    private val t = DoubleArray(json?.length() ?: 0) { json!!.getJSONArray(it).getDouble(0) }
    private val v = DoubleArray(json?.length() ?: 0) {
      val x = json!!.getJSONArray(it).getDouble(1)
      if (log) ln(max(1.0, x)) else x
    }
    private var i = 0
    val max: Double get() = if (v.isEmpty()) fallback else v.maxOf { if (log) exp(it) else it }

    /** Value at timeline seconds [s]; call with non-decreasing times. */
    fun at(s: Double): Double {
      if (v.isEmpty()) return fallback
      while (i + 1 < t.size && t[i + 1] <= s) i++
      val y = when {
        s <= t[0] -> v[0]
        i + 1 >= t.size -> v[v.size - 1]
        else -> {
          val a = t[i]
          val b = t[i + 1]
          if (b > a) v[i] + (v[i + 1] - v[i]) * (s - a) / (b - a) else v[i + 1]
        }
      }
      return if (log) exp(y) else y
    }

    fun maxFrom(s: Double): Double {
      var m = 0.0
      for (k in t.indices) if (t[k] >= s) m = max(m, if (log) exp(v[k]) else v[k])
      return m
    }
  }

  /** Playback speed by source position (seconds), linear between points. */
  class RateCurve(json: JSONArray) {
    private val x = DoubleArray(json.length()) { json.getJSONArray(it).getDouble(0) }
    private val y = DoubleArray(json.length()) { json.getJSONArray(it).getDouble(1) }

    fun at(s: Double): Double {
      if (x.isEmpty()) return 1.0
      if (s <= x[0]) return y[0]
      for (k in 1 until x.size) {
        if (s <= x[k]) return if (x[k] > x[k - 1]) y[k - 1] + (y[k] - y[k - 1]) * (s - x[k - 1]) / (x[k] - x[k - 1]) else y[k]
      }
      return y[y.size - 1]
    }
  }

  /** A decoded span of a source file (16-bit stereo at RATE), frames counted from `offset`. */
  class Span(val pcm: PcmFile, val offset: Int) {
    fun get(frame: Int, ch: Int): Float = pcm.get(frame - offset, ch)

    /** Cubic (Catmull-Rom) interpolated sample. */
    fun at(pos: Double, ch: Int): Float {
      val i = kotlin.math.floor(pos).toInt()
      val f = (pos - i).toFloat()
      if (f == 0f) return get(i, ch)
      val y0 = get(i - 1, ch)
      val y1 = get(i, ch)
      val y2 = get(i + 1, ch)
      val y3 = get(i + 2, ch)
      val c1 = 0.5f * (y2 - y0)
      val c2 = y0 - 2.5f * y1 + 2f * y2 - 0.5f * y3
      val c3 = 0.5f * (y3 - y0) + 1.5f * (y1 - y2)
      return ((c3 * f + c2) * f + c1) * f + y1
    }

    fun close() {
      pcm.close()
      pcm.file.delete()
    }
  }

  /**
   * WSOLA time-stretch + resampling key shift. Grain k is centred on output frame start + k·HOP and
   * reads around source position C_k, which advances by HOP · rate: output time and source position
   * stay in exact correspondence (no drift, no latency); the grain start is nudged by up to SEEK
   * frames to continue the previous grain's waveform. At rate 1 and no shift it reproduces the input.
   */
  class Stretcher(private val src: Span, private val rate: RateCurve, semitones: Double, fromSec: Double) {
    companion object {
      const val HOP = 1024
      const val N = 2 * HOP
      const val SEEK = 384
    }

    private val pitch = 2.0.pow(semitones / 12.0)
    private val window = FloatArray(N) { (0.5 - 0.5 * cos(2 * PI * it / N)).toFloat() }
    private var centre: Double
    private var lastStart: Double
    private val tail = Array(2) { FloatArray(HOP) }
    private val buf = Array(2) { FloatArray(HOP) }
    private var bufPos = HOP
    private val ref = FloatArray(HOP / 4)

    init {
      val from = fromSec * RATE
      // Grain -1, so the overlap-add is complete from the clip's start.
      centre = from - HOP * rate.at(fromSec)
      lastStart = centre - HOP * pitch
      grain(lastStart, null)
      centre = from
    }

    private fun mono(pos: Double): Float = 0.5f * (src.at(pos, 0) + src.at(pos, 1))

    private fun grain(start: Double, into: Array<FloatArray>?) {
      for (j in 0 until N) {
        val p = start + j * pitch
        val w = window[j]
        if (j < HOP) {
          if (into != null) for (c in 0 until 2) into[c][j] = tail[c][j] + src.at(p, c) * w
        } else {
          for (c in 0 until 2) tail[c][j - HOP] = src.at(p, c) * w
        }
      }
    }

    private val region = FloatArray(2 * SEEK + 4 * (HOP / 4) * 4 + 16)

    private fun bestStart(): Double {
      val nominal = centre - HOP * pitch
      val target = lastStart + HOP * pitch
      for (j in ref.indices) ref[j] = mono(target + 4 * j * pitch)
      // Candidates on whole frames around the nominal start (plenty for picking the best fit).
      val base = kotlin.math.floor(nominal).toInt() - SEEK
      val steps = IntArray(ref.size) { (4 * it * pitch).toInt() }
      val need = 2 * SEEK + steps[steps.size - 1] + 2
      for (k in 0 until min(need, region.size)) {
        region[k] = 0.5f * (src.get(base + k, 0) + src.get(base + k, 1))
      }
      val scores = DoubleArray(SEEK + 1)
      var top = -2.0
      for (i in 0..SEEK) {
        val d = 2 * i
        var xy = 0.0
        var yy = 0.0
        for (j in ref.indices) {
          val k = d + steps[j]
          val y = if (k < region.size) region[k] else 0f
          xy += ref[j] * y
          yy += y * y
        }
        scores[i] = if (yy > 1e-12) xy / sqrt(yy) else -1.0
        if (scores[i] > top) top = scores[i]
      }
      // Of the good fits, the one nearest the exact position: always taking the very best drifts
      // to the edge of the window when tempo or key change (grains a few ms early or late, which
      // would blur the beat against the other song).
      var bestD = SEEK
      var bestDist = Int.MAX_VALUE
      for (i in 0..SEEK) {
        val s = scores[i]
        val peak = (i == 0 || s >= scores[i - 1]) && (i == SEEK || s >= scores[i + 1])
        if (peak && s >= top - 0.15 * abs(top)) {
          val dist = abs(2 * i - SEEK)
          if (dist < bestDist) {
            bestDist = dist
            bestD = 2 * i
          }
        }
      }
      return nominal + (bestD - SEEK)
    }

    /** Next output frame (stereo) into [out]. */
    fun next(out: FloatArray) {
      if (bufPos >= HOP) {
        val start = if (pitch == 1.0 && abs(rate.at(centre / RATE) - 1.0) < 1e-9 &&
          abs(centre - HOP - (lastStart + HOP)) < 1e-6
        ) centre - HOP else bestStart()
        grain(start, buf)
        lastStart = start
        centre += HOP * rate.at(centre / RATE)
        bufPos = 0
      }
      out[0] = buf[0][bufPos]
      out[1] = buf[1][bufPos]
      bufPos++
    }

    /** Source position (s) of the grain being played. */
    val position: Double get() = (centre - HOP) / RATE
  }

  /**
   * Tape / turntable playback for brakes and spin-backs: the read head moves at `speed` (timeline
   * keyed, may go to 0 or backwards), so pitch follows speed like a record slowing down.
   */
  class TapeReader(private val src: Span, fromSec: Double, private val speed: Lane) {
    private var pos = fromSec * RATE

    fun next(sec: Double, out: FloatArray) {
      out[0] = src.at(pos, 0)
      out[1] = src.at(pos, 1)
      pos += speed.at(sec)
    }
  }

  /** Freeverb (Schroeder–Moorer: 8 damped combs, 4 allpasses per channel), shared by all clips. */
  class Reverb {
    private class Comb(size: Int) {
      private val buf = FloatArray(size)
      private var i = 0
      private var store = 0f

      fun process(x: Float, feedback: Float, damp: Float): Float {
        val y = buf[i]
        store = y * (1 - damp) + store * damp
        buf[i] = x + store * feedback
        i = (i + 1) % buf.size
        return y
      }
    }

    private class Allpass(size: Int) {
      private val buf = FloatArray(size)
      private var i = 0

      fun process(x: Float): Float {
        val b = buf[i]
        buf[i] = x + b * 0.5f
        i = (i + 1) % buf.size
        return b - x
      }
    }

    private val combL = intArrayOf(1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617).map { Comb(it) }
    private val combR = intArrayOf(1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617).map { Comb(it + 23) }
    private val apL = intArrayOf(556, 441, 341, 225).map { Allpass(it) }
    private val apR = intArrayOf(556, 441, 341, 225).map { Allpass(it + 23) }
    private val feedback = 0.84f * 0.28f + 0.7f
    private val damp = 0.2f

    /** Adds the wet signal for mono input [x] to [out]. */
    fun process(x: Float, out: FloatArray) {
      val input = x * 0.015f
      var l = 0f
      var r = 0f
      for (c in combL) l += c.process(input, feedback, damp)
      for (c in combR) r += c.process(input, feedback, damp)
      for (a in apL) l = a.process(l)
      for (a in apR) r = a.process(r)
      out[0] += l * 3f
      out[1] += r * 3f
    }
  }

  /** RBJ biquad, stereo. */
  class Biquad {
    private var b0 = 1.0
    private var b1 = 0.0
    private var b2 = 0.0
    private var a1 = 0.0
    private var a2 = 0.0
    private val z1 = DoubleArray(2)
    private val z2 = DoubleArray(2)

    fun highPass(f: Double) = pass(f, true)
    fun lowPass(f: Double) = pass(f, false)

    private fun pass(fc: Double, high: Boolean) {
      val f = fc.coerceIn(10.0, RATE * 0.45)
      val w = 2 * PI * f / RATE
      val alpha = sin(w) / (2 * 0.7071)
      val c = cos(w)
      val a0 = 1 + alpha
      if (high) {
        b0 = (1 + c) / 2 / a0
        b1 = -(1 + c) / a0
        b2 = b0
      } else {
        b0 = (1 - c) / 2 / a0
        b1 = (1 - c) / a0
        b2 = b0
      }
      a1 = -2 * c / a0
      a2 = (1 - alpha) / a0
    }

    fun lowShelf(db: Double, f: Double = 200.0) {
      val a = 10.0.pow(db / 40)
      val w = 2 * PI * f / RATE
      val c = cos(w)
      val alpha = sin(w) / 2 * sqrt(2.0)
      val sq = 2 * sqrt(a) * alpha
      val a0 = (a + 1) + (a - 1) * c + sq
      b0 = a * ((a + 1) - (a - 1) * c + sq) / a0
      b1 = 2 * a * ((a - 1) - (a + 1) * c) / a0
      b2 = a * ((a + 1) - (a - 1) * c - sq) / a0
      a1 = -2 * ((a - 1) + (a + 1) * c) / a0
      a2 = ((a + 1) + (a - 1) * c - sq) / a0
    }

    fun process(x: Float, ch: Int): Float {
      val y = b0 * x + z1[ch]
      z1[ch] = b1 * x - a1 * y + z2[ch]
      z2[ch] = b2 * x - a2 * y
      return y.toFloat()
    }
  }

  /** Ping-pong echo with a darkening feedback path. */
  class Echo(delaySec: Double) {
    private val size = max(1, (delaySec * RATE).toInt())
    private val l = FloatArray(size)
    private val r = FloatArray(size)
    private var i = 0
    private var lpL = 0f
    private var lpR = 0f

    fun process(inL: Float, inR: Float, send: Float, out: FloatArray) {
      val wl = l[i]
      val wr = r[i]
      lpL += 0.45f * (wl - lpL)
      lpR += 0.45f * (wr - lpR)
      l[i] = (inL + inR) * 0.5f * send + lpR * 0.48f
      r[i] = lpL * 0.48f
      i = (i + 1) % size
      out[0] = wl * 0.8f
      out[1] = wr * 0.8f
    }
  }

  private class ClipState(
    val json: JSONObject,
    val startFrame: Long,
    val endFrame: Long,
    val tailFrames: Long,
  ) {
    var span: Span? = null
    var stretcher: Stretcher? = null
    var tape: TapeReader? = null
    var done = false
    val isTape = json.optBoolean("tape", false)
    val path: String = json.getString("path")
    val gain = json.getDouble("gain").toFloat()
    val vol = Lane(json.optJSONArray("vol"), false, 1.0)
    val hp = Lane(json.optJSONArray("hp"), true, 20.0)
    val lp = Lane(json.optJSONArray("lp"), true, 20000.0)
    val bass = Lane(json.optJSONArray("bass"), false, 0.0)
    val echoSend = Lane(json.optJSONArray("echo"), false, 0.0)
    val reverbSend = Lane(json.optJSONArray("reverb"), false, 0.0)
    val speed = Lane(json.optJSONArray("speed"), false, 1.0)
    val echo: Echo? = if (echoSend.max > 0) Echo(json.optDouble("echoDelay", 0.375).coerceIn(0.05, 1.5)) else null
    val fHp = Biquad()
    val fLp = Biquad()
    val fBass = Biquad()
    var fHz = -1.0
    var fLz = -1.0
    var fBz = 999.0
  }

  /** Noise riser / impact generators. */
  private class FxState(val type: String, val start: Long, val length: Long, val gain: Float) {
    private var seed = 0x9E3779B9.toInt() xor start.toInt()
    private val lowL = DoubleArray(2)
    private val lowR = DoubleArray(2)
    private var phase = 0.0

    private fun noise(): Float {
      seed = seed xor (seed shl 13)
      seed = seed xor (seed ushr 17)
      seed = seed xor (seed shl 5)
      return (seed / 2147483648.0).toFloat()
    }

    /** State-variable band-pass, [s] = [low, band]. */
    private fun svf(x: Float, f: Double, s: DoubleArray): Float {
      val g = 2 * sin(PI * min(f, RATE * 0.2) / RATE)
      val q = 0.7
      s[0] += g * s[1]
      val high = x - s[0] - q * s[1]
      s[1] += g * high
      return s[1].toFloat()
    }

    fun add(frame: Long, out: FloatArray) {
      val k = frame - start
      if (k < 0 || k >= length) return
      val t = k.toDouble() / length
      if (type == "riser") {
        val f = 400.0 * (9000.0 / 400.0).pow(t)
        val env = (t * t * gain).toFloat()
        out[0] += svf(noise(), f, lowL) * env * 0.9f
        out[1] += svf(noise(), f, lowR) * env * 0.9f
      } else if (type == "crackle") {
        // Vinyl: a soft hiss and random dust clicks (about ten a second), fading in and out.
        val edge = min(1.0, min(k.toDouble(), (length - k).toDouble()) / RATE).toFloat()
        val hiss = svf(noise(), 6000.0, lowL) * 0.012f
        var click = 0f
        if (clickLeft > 0) {
          clickLeft--
          click = clickAmp * noise() * (clickLeft / 40f)
        } else if (abs(noise()) < 10f / RATE) {
          clickLeft = 40
          clickAmp = 0.05f + 0.25f * abs(noise())
        }
        val v = (hiss + click) * gain * edge
        out[0] += v
        out[1] += v
      } else if (type == "impact") {
        val sec = k.toDouble() / RATE
        val f = 38 + 34 * exp(-sec / 0.12)
        phase += 2 * PI * f / RATE
        val boom = sin(phase) * exp(-sec / 0.45)
        val hit = noise() * exp(-sec / 0.05) * 0.35
        val v = ((boom + hit) * gain).toFloat()
        out[0] += v
        out[1] += v
      }
    }
    private var clickLeft = 0
    private var clickAmp = 0f
  }

  /** Look-ahead peak limiter (≈ -1 dBFS ceiling). */
  private class Limiter {
    private val ahead = 256
    private val ceiling = 0.89f
    private val dl = FloatArray(ahead)
    private val dr = FloatArray(ahead)
    private val need = FloatArray(ahead)
    private var i = 0
    private var g = 1f
    private val release = exp(-1.0 / (0.12 * RATE)).toFloat()

    fun process(frame: FloatArray) {
      val peak = max(abs(frame[0]), abs(frame[1]))
      need[i] = if (peak > ceiling) ceiling / peak else 1f
      var target = 1f
      for (k in 0 until ahead) target = min(target, need[k])
      g = if (target < g) target else target + (g - target) * release
      val ol = dl[i]
      val or = dr[i]
      dl[i] = frame[0]
      dr[i] = frame[1]
      i = (i + 1) % ahead
      frame[0] = (ol * g).coerceIn(-1f, 1f)
      frame[1] = (or * g).coerceIn(-1f, 1f)
    }

    val latency = ahead
  }

  private fun decodeSpan(context: Context, path: String, from: Double, to: Double, dir: File, name: String): Span {
    val uri = if (path.contains("://")) Uri.parse(path) else Uri.fromFile(File(path))
    val first = max(0L, ((from - 2.0) * RATE).toLong())
    val last = ((to + 2.0) * RATE).toLong()
    val out = File(dir, "$name.pcm")
    var frame = 0L
    BufferedOutputStream(FileOutputStream(out), 1 shl 16).use { os ->
      val bytes = ByteArray(4)
      AudioIO.decode(context, uri, RATE, 2) { f ->
        if (frame in first..last) {
          for (c in 0 until 2) {
            val s = (f[c].coerceIn(-1f, 1f) * 32767f).toInt()
            bytes[2 * c] = (s and 0xff).toByte()
            bytes[2 * c + 1] = ((s shr 8) and 0xff).toByte()
          }
          os.write(bytes)
        }
        frame++
      }
    }
    return Span(PcmFile(out, RATE, 2), first.toInt())
  }

  /** One decoded file shared by every clip that plays from it. */
  private class SharedSpan(var from: Double, var to: Double) {
    var users = 0
    var span: Span? = null
  }

  private fun release(shared: Map<String, SharedSpan>, c: ClipState) {
    c.span = null
    c.stretcher = null
    c.tape = null
    val sh = shared[c.path] ?: return
    sh.users--
    if (sh.users <= 0) {
      sh.span?.close()
      sh.span = null
    }
  }

  /** Timeline length (s) of playing source [s0, s1] at the curve's speeds (matches plan.ts playTime). */
  private fun playTime(rate: JSONArray, s0: Double, s1: Double): Double {
    val curve = RateCurve(rate)
    var t = 0.0
    var s = s0
    val step = 0.01
    while (s < s1) {
      val d = min(step, s1 - s)
      t += d / curve.at(s + d / 2)
      s += d
    }
    return t
  }

  fun render(
    context: Context,
    planJson: String,
    out: File,
    cancelled: () -> Boolean,
    progress: (Double) -> Unit,
  ): Double {
    val plan = JSONObject(planJson)
    val clipsJson = plan.getJSONArray("clips")
    val fxJson = plan.optJSONArray("fx") ?: JSONArray()
    val total = (plan.getDouble("duration") * RATE).toLong()
    val work = File(context.cacheDir, "remix").apply { mkdirs() }
    work.listFiles()?.forEach { it.delete() }

    val clips = (0 until clipsJson.length()).map { k ->
      val c = clipsJson.getJSONObject(k)
      val at = c.getDouble("at")
      val tape = c.optBoolean("tape", false)
      val len = if (tape) c.getDouble("len") else playTime(c.getJSONArray("rate"), c.getDouble("from"), c.getDouble("to"))
      val start = (at * RATE).toLong() - (if (tape) 0 else Stretcher.HOP)
      val end = ((at + len) * RATE).toLong()
      val echo = Lane(c.optJSONArray("echo"), false, 0.0)
      val tail = if (echo.maxFrom(at + len - 1.5) > 0.01) (3.5 * RATE).toLong() else 0L
      ClipState(c, start, end, tail)
    }.sortedBy { it.startFrame }
    // Each file is decoded once, covering every clip that plays from it (loops, rolls and edits
    // reuse a song many times), and released after its last clip.
    val shared = HashMap<String, SharedSpan>()
    for (c in clips) {
      val from = c.json.getDouble("from")
      val to = c.json.getDouble("to")
      val sh = shared.getOrPut(c.path) { SharedSpan(from, to) }
      sh.from = min(sh.from, from)
      sh.to = max(sh.to, to)
      sh.users++
    }
    val reverb = if (clips.any { it.reverbSend.max > 0 }) Reverb() else null
    var reverbIn = 0f
    val fxs = (0 until fxJson.length()).map { k ->
      val f = fxJson.getJSONObject(k)
      FxState(
        f.getString("type"),
        (f.getDouble("at") * RATE).toLong(),
        (f.getDouble("length") * RATE).toLong(),
        f.getDouble("gain").toFloat(),
      )
    }

    val writer = AacWriter(out, RATE, 2, 256_000)
    val limiter = Limiter()
    val frame = FloatArray(2)
    val s = FloatArray(2)
    val wet = FloatArray(2)
    var lastReport = -1.0
    try {
      var n = 0L
      val end = total + limiter.latency
      var next = 0
      val active = ArrayList<ClipState>()
      while (n < end) {
        if (n and 1023L == 0L) {
          if (cancelled()) throw StudioException("Cancelled")
          while (next < clips.size && clips[next].startFrame <= n + 1024) active.add(clips[next++])
          active.removeAll { it.done }
          val p = n.toDouble() / end
          if (p - lastReport >= 0.01) {
            lastReport = p
            progress(p)
          }
        }
        frame[0] = 0f
        frame[1] = 0f
        reverbIn = 0f
        if (n < total) {
          val sec = n.toDouble() / RATE
          for (c in active) {
            if (n < c.startFrame) continue
            if (n >= c.endFrame + c.tailFrames) {
              c.done = true
              release(shared, c)
              continue
            }
            if (c.span == null) {
              val sh = shared.getValue(c.path)
              if (sh.span == null) {
                sh.span = decodeSpan(context, c.path, sh.from, sh.to, work, "span${sh.hashCode()}")
              }
              c.span = sh.span
              if (c.isTape) c.tape = TapeReader(c.span!!, c.json.getDouble("from"), c.speed)
              else
                c.stretcher = Stretcher(
                  c.span!!, RateCurve(c.json.getJSONArray("rate")), c.json.optDouble("semitones", 0.0),
                  c.json.getDouble("from"),
                )
            }
            if (n < c.endFrame) {
              val t = c.tape
              if (t != null) t.next(sec, s) else c.stretcher!!.next(s)
            } else {
              s[0] = 0f
              s[1] = 0f
            }
            if (n and 31L == 0L) {
              val h = c.hp.at(sec)
              val l = c.lp.at(sec)
              val b = c.bass.at(sec)
              if (abs(h - c.fHz) > 0.5) c.fHp.highPass(h).also { c.fHz = h }
              if (abs(l - c.fLz) > 1) c.fLp.lowPass(min(l, RATE * 0.45)).also { c.fLz = l }
              if (abs(b - c.fBz) > 0.05) c.fBass.lowShelf(b).also { c.fBz = b }
            }
            val g = c.gain * c.vol.at(sec).toFloat()
            for (ch in 0 until 2) s[ch] = c.fLp.process(c.fHp.process(c.fBass.process(s[ch], ch), ch), ch) * g
            frame[0] += s[0]
            frame[1] += s[1]
            val e = c.echo
            if (e != null) {
              e.process(s[0], s[1], c.echoSend.at(sec).toFloat(), wet)
              frame[0] += wet[0]
              frame[1] += wet[1]
            }
            if (reverb != null) reverbIn += (s[0] + s[1]) * 0.5f * c.reverbSend.at(sec).toFloat()
          }
          reverb?.process(reverbIn, frame)
          for (f in fxs) f.add(n, frame)
        }
        limiter.process(frame)
        if (n >= limiter.latency) writer.writeFrame(frame)
        n++
      }
    } finally {
      for (sh in shared.values) sh.span?.close()
      try {
        writer.close()
      } finally {
        work.listFiles()?.forEach { it.delete() }
      }
    }
    progress(1.0)
    return writer.durationSec
  }

  /** Square cover from up to four artworks (2×2 grid; fewer fill the space). */
  fun collage(paths: List<String>, out: File, size: Int = 1000) {
    val images = paths.mapNotNull { p ->
      val f = File(if (p.startsWith("file://")) Uri.parse(p).path ?: p else p)
      if (f.exists()) BitmapFactory.decodeFile(f.path) else null
    }.take(4)
    if (images.isEmpty()) throw StudioException("No artwork")
    val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bmp)
    val paint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)
    val h = size / 2
    val cells: List<Rect> = when (images.size) {
      1 -> listOf(Rect(0, 0, size, size))
      2 -> listOf(Rect(0, 0, h, size), Rect(h, 0, size, size))
      3 -> listOf(Rect(0, 0, h, size), Rect(h, 0, size, h), Rect(h, h, size, size))
      else -> listOf(Rect(0, 0, h, h), Rect(h, 0, size, h), Rect(0, h, h, size), Rect(h, h, size, size))
    }
    images.forEachIndexed { i, img ->
      val cell = cells[i]
      // Centre-crop to the cell's aspect.
      val cw = cell.width().toFloat()
      val ch = cell.height().toFloat()
      val scale = max(cw / img.width, ch / img.height)
      val sw = (cw / scale).toInt()
      val sh = (ch / scale).toInt()
      val sx = (img.width - sw) / 2
      val sy = (img.height - sh) / 2
      canvas.drawBitmap(img, Rect(sx, sy, sx + sw, sy + sh), cell, paint)
      img.recycle()
    }
    FileOutputStream(out).use { bmp.compress(Bitmap.CompressFormat.JPEG, 90, it) }
    bmp.recycle()
  }
}
