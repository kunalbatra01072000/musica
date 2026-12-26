package expo.modules.musicastudio

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.net.Uri
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import android.text.style.ForegroundColorSpan
import org.json.JSONObject
import java.io.File
import java.nio.ByteBuffer
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Lyric video: a 9:16 MP4 of a recording with its artwork (blurred behind, and as a cover), the
 * title, and the lyrics wiping word by word, over the recording's audio. Frames are drawn with a
 * Canvas, encoded to H.264 with MediaCodec, and muxed with the recording's AAC track (copied, not
 * re-encoded). Mirrors LyricVideo.swift; the spec comes from src/studio/video.ts.
 */
object LyricVideo {
  private class Word(val start: Double, val end: Double, val text: String)
  private class Line(val start: Double, val end: Double, val words: List<Word>)

  fun render(
    context: Context,
    specJson: String,
    out: File,
    cancelled: () -> Boolean,
    progress: (Double) -> Unit,
  ): Double {
    val spec = JSONObject(specJson)
    val w = spec.optInt("width", 720)
    val h = spec.optInt("height", 1280)
    val fps = spec.optInt("fps", 24)
    val duration = spec.getDouble("duration")
    val audio = spec.getString("audio")
    val accent = Color.parseColor(spec.optString("accent", "#FFD54A"))
    val lines = parseLines(spec)
    val frames = max(1, (duration * fps).toInt())

    val background = background(context, spec.optString("artwork", ""), spec.optString("title"), spec.optString("subtitle"), w, h)
    val frame = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(frame)
    val pixels = IntArray(w * h)
    val painter = LyricPainter(w, h, accent)

    val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, w, h).apply {
      setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible)
      setInteger(MediaFormat.KEY_BIT_RATE, 4_000_000)
      setInteger(MediaFormat.KEY_FRAME_RATE, fps)
      setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 2)
    }
    val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
    codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
    codec.start()
    out.parentFile?.mkdirs()
    if (out.exists()) out.delete()
    val muxer = MediaMuxer(out.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
    val extractor = MediaExtractor()
    extractor.setDataSource(context, if (audio.contains("://")) Uri.parse(audio) else Uri.fromFile(File(audio)), null)
    var audioIndex = -1
    for (i in 0 until extractor.trackCount) {
      if (extractor.getTrackFormat(i).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true) {
        audioIndex = i
        break
      }
    }
    if (audioIndex < 0) {
      codec.release(); muxer.release(); extractor.release()
      throw StudioException("The recording has no audio")
    }
    extractor.selectTrack(audioIndex)
    var videoTrack = -1
    var audioTrack = -1
    var started = false
    val info = MediaCodec.BufferInfo()
    var next = 0
    var inputDone = false
    var outputDone = false
    try {
      while (!outputDone) {
        if (cancelled()) throw StudioException("Cancelled")
        if (!inputDone) {
          val idx = codec.dequeueInputBuffer(10_000)
          if (idx >= 0) {
            if (next >= frames) {
              codec.queueInputBuffer(idx, 0, 0, frameUs(next, fps), MediaCodec.BUFFER_FLAG_END_OF_STREAM)
              inputDone = true
            } else {
              val t = next.toDouble() / fps
              canvas.drawBitmap(background, 0f, 0f, null)
              painter.draw(canvas, lines, t, duration)
              frame.getPixels(pixels, 0, w, 0, 0, w, h)
              val image = codec.getInputImage(idx) ?: throw StudioException("The video encoder isn't available")
              fillYuv(image, pixels, w, h)
              codec.queueInputBuffer(idx, 0, w * h * 3 / 2, frameUs(next, fps), 0)
              next++
              if (next % fps == 0) progress(min(0.98, next.toDouble() / frames))
            }
          }
        }
        var drained = false
        while (!drained) {
          val o = codec.dequeueOutputBuffer(info, if (inputDone) 10_000 else 0)
          when {
            o == MediaCodec.INFO_TRY_AGAIN_LATER -> drained = true
            o == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
              videoTrack = muxer.addTrack(codec.outputFormat)
              audioTrack = muxer.addTrack(extractor.getTrackFormat(audioIndex))
              muxer.start()
              started = true
            }
            o >= 0 -> {
              val buf = codec.getOutputBuffer(o)!!
              if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) info.size = 0
              if (info.size > 0 && started) {
                buf.position(info.offset)
                buf.limit(info.offset + info.size)
                muxer.writeSampleData(videoTrack, buf, info)
              }
              codec.releaseOutputBuffer(o, false)
              if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) {
                outputDone = true
                drained = true
              }
            }
          }
        }
      }
      if (!started) throw StudioException("The video encoder produced nothing")
      // The recording's audio, copied as it is, up to the video's length.
      val sample = ByteBuffer.allocate(1 shl 20)
      val ai = MediaCodec.BufferInfo()
      val endUs = (duration * 1_000_000).toLong()
      while (true) {
        val n = extractor.readSampleData(sample, 0)
        if (n < 0) break
        val time = extractor.sampleTime
        if (time > endUs) break
        ai.set(0, n, time, if (extractor.sampleFlags and MediaExtractor.SAMPLE_FLAG_SYNC != 0) MediaCodec.BUFFER_FLAG_KEY_FRAME else 0)
        muxer.writeSampleData(audioTrack, sample, ai)
        extractor.advance()
      }
      progress(1.0)
    } catch (e: Throwable) {
      try { if (started) muxer.stop() } catch (_: Throwable) {}
      muxer.release()
      codec.stop(); codec.release()
      extractor.release()
      out.delete()
      throw e
    }
    muxer.stop()
    muxer.release()
    codec.stop()
    codec.release()
    extractor.release()
    background.recycle()
    frame.recycle()
    return duration
  }

  private fun frameUs(i: Int, fps: Int) = i * 1_000_000L / fps

  /** ARGB pixels into the encoder's YUV 4:2:0 image (any plane layout), BT.601 limited range. */
  private fun fillYuv(image: android.media.Image, argb: IntArray, w: Int, h: Int) {
    val planes = image.planes
    val y = planes[0].buffer
    val yRow = planes[0].rowStride
    val yPix = planes[0].pixelStride
    for (row in 0 until h) {
      val base = row * w
      val o = row * yRow
      for (col in 0 until w) {
        val c = argb[base + col]
        val r = (c shr 16) and 0xff
        val g = (c shr 8) and 0xff
        val b = c and 0xff
        y.put(o + col * yPix, (((66 * r + 129 * g + 25 * b + 128) shr 8) + 16).toByte())
      }
    }
    val u = planes[1].buffer
    val v = planes[2].buffer
    val uRow = planes[1].rowStride
    val uPix = planes[1].pixelStride
    val vRow = planes[2].rowStride
    val vPix = planes[2].pixelStride
    for (row in 0 until h / 2) {
      for (col in 0 until w / 2) {
        val c = argb[(row * 2) * w + col * 2]
        val r = (c shr 16) and 0xff
        val g = (c shr 8) and 0xff
        val b = c and 0xff
        u.put(row * uRow + col * uPix, (((-38 * r - 74 * g + 112 * b + 128) shr 8) + 128).toByte())
        v.put(row * vRow + col * vPix, (((112 * r - 94 * g - 18 * b + 128) shr 8) + 128).toByte())
      }
    }
  }

  private fun parseLines(spec: JSONObject): List<Line> {
    val arr = spec.optJSONArray("lines") ?: return emptyList()
    return (0 until arr.length()).map { i ->
      val l = arr.getJSONObject(i)
      val wa = l.getJSONArray("words")
      Line(
        l.getDouble("start"),
        l.getDouble("end"),
        (0 until wa.length()).map { j ->
          val x = wa.getJSONArray(j)
          Word(x.getDouble(0), x.getDouble(1), x.getString(2))
        },
      )
    }
  }

  /** The still part of every frame: blurred artwork, a darkening gradient, the cover and the title. */
  private fun background(context: Context, artwork: String, title: String, subtitle: String, w: Int, h: Int): Bitmap {
    val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
    val c = Canvas(bmp)
    c.drawColor(Color.rgb(26, 22, 48))
    val art = if (artwork.isNotEmpty()) decode(context, artwork) else null
    if (art != null) {
      // A cheap, smooth blur: shrink a lot, then scale back up with filtering (twice).
      val scale = max(w.toFloat() / art.width, h.toFloat() / art.height)
      val cw = (art.width * scale).roundToInt()
      val ch = (art.height * scale).roundToInt()
      val tiny = Bitmap.createScaledBitmap(art, max(1, cw / 24), max(1, ch / 24), true)
      val mid = Bitmap.createScaledBitmap(tiny, max(1, cw / 6), max(1, ch / 6), true)
      val big = Bitmap.createScaledBitmap(mid, cw, ch, true)
      c.drawBitmap(big, ((w - cw) / 2).toFloat(), ((h - ch) / 2).toFloat(), null)
      tiny.recycle(); mid.recycle(); big.recycle()
    }
    val shade = Paint().apply {
      shader = LinearGradient(0f, 0f, 0f, h.toFloat(), intArrayOf(Color.argb(110, 0, 0, 0), Color.argb(215, 8, 8, 14)), null, Shader.TileMode.CLAMP)
    }
    c.drawRect(0f, 0f, w.toFloat(), h.toFloat(), shade)
    val side = w * 0.58f
    val left = (w - side) / 2
    val top = h * 0.12f
    val rect = RectF(left, top, left + side, top + side)
    if (art != null) {
      c.save()
      c.clipPath(Path().apply { addRoundRect(rect, 28f, 28f, Path.Direction.CW) })
      val s = max(side / art.width, side / art.height)
      val dw = art.width * s
      val dh = art.height * s
      c.drawBitmap(art, null, RectF(left + (side - dw) / 2, top + (side - dh) / 2, left + (side + dw) / 2, top + (side + dh) / 2), Paint(Paint.FILTER_BITMAP_FLAG))
      c.restore()
      art.recycle()
    } else {
      c.drawRoundRect(rect, 28f, 28f, Paint().apply { color = Color.argb(60, 255, 255, 255) })
    }
    val titlePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.WHITE
      textSize = w * 0.058f
      typeface = Typeface.DEFAULT_BOLD
      textAlign = Paint.Align.CENTER
    }
    val subPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.argb(190, 255, 255, 255)
      textSize = w * 0.042f
      textAlign = Paint.Align.CENTER
    }
    val ty = rect.bottom + w * 0.11f
    c.drawText(TextUtils.ellipsize(title, titlePaint, w * 0.86f, TextUtils.TruncateAt.END).toString(), w / 2f, ty, titlePaint)
    if (subtitle.isNotEmpty())
      c.drawText(TextUtils.ellipsize(subtitle, subPaint, w * 0.86f, TextUtils.TruncateAt.END).toString(), w / 2f, ty + w * 0.065f, subPaint)
    val mark = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.argb(120, 255, 255, 255)
      textSize = w * 0.03f
      textAlign = Paint.Align.CENTER
    }
    c.drawText("Sung with musica", w / 2f, h - w * 0.05f, mark)
    return bmp
  }

  private fun decode(context: Context, path: String): Bitmap? = try {
    val uri = if (path.contains("://")) Uri.parse(path) else Uri.fromFile(File(path))
    context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it) }
  } catch (_: Throwable) {
    null
  }

  /** The lyrics part of a frame: the line being sung (wiping word by word), the next one, progress. */
  private class LyricPainter(private val w: Int, private val h: Int, private val accent: Int) {
    private val current = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      textSize = w * 0.066f
      typeface = Typeface.DEFAULT_BOLD
    }
    private val upcoming = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
      textSize = w * 0.046f
      color = Color.argb(140, 255, 255, 255)
    }
    private val bar = Paint().apply { color = Color.argb(70, 255, 255, 255) }
    private val fill = Paint().apply { color = Color.WHITE }
    private val cache = HashMap<String, StaticLayout>()
    private val width = (w * 0.86f).toInt()

    private fun layout(key: String, text: CharSequence, paint: TextPaint): StaticLayout =
      cache.getOrPut(key) {
        if (cache.size > 64) cache.clear()
        StaticLayout.Builder.obtain(text, 0, text.length, paint, width)
          .setAlignment(Layout.Alignment.ALIGN_CENTER)
          .setMaxLines(3)
          .setEllipsize(TextUtils.TruncateAt.END)
          .build()
      }

    fun draw(c: Canvas, lines: List<Line>, t: Double, duration: Double) {
      // The line being sung (from just before it starts to a second after it ends), then the next.
      val last = lines.indexOfLast { it.start - 0.4 <= t }
      val now = lines.getOrNull(last)?.takeIf { t <= it.end + 1.0 }
      val upIndex = last + 1
      val i = last
      val top = h * 0.66f
      var y = top
      if (now != null) {
        val sung = now.words.count { it.start <= t }
        val text = SpannableStringBuilder()
        now.words.forEachIndexed { k, word ->
          val s = text.length
          text.append(word.text)
          text.setSpan(ForegroundColorSpan(if (k < sung) accent else Color.argb(150, 255, 255, 255)), s, text.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          if (k < now.words.size - 1) text.append(' ')
        }
        val l = layout("c$i:$sung", text, current)
        c.save(); c.translate((w - width) / 2f, y); l.draw(c); c.restore()
        y += l.height + w * 0.04f
      }
      lines.getOrNull(upIndex)?.let { up ->
        val text = up.words.joinToString(" ") { it.text }
        val l = layout("u$upIndex", text, upcoming)
        c.save(); c.translate((w - width) / 2f, y); l.draw(c); c.restore()
      }
      val bx = w * 0.07f
      val by = h * 0.91f
      val bw = w * 0.86f
      c.drawRoundRect(RectF(bx, by, bx + bw, by + 6f), 3f, 3f, bar)
      val p = if (duration > 0) (t / duration).coerceIn(0.0, 1.0).toFloat() else 0f
      c.drawRoundRect(RectF(bx, by, bx + bw * p, by + 6f), 3f, 3f, fill)
    }
  }
}
