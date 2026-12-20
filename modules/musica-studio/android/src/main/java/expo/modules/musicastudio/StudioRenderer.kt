package expo.modules.musicastudio

import android.content.Context
import android.net.Uri
import java.io.File

/** Mixes a recorded take with the song offline, with the same key shift and voice effects as live. */
object StudioRenderer {
  fun render(
    context: Context,
    instrumental: Uri,
    vocals: Uri,
    voice: Uri,
    out: File,
    mix: StudioMix,
    songStart: Double,
    offsetMs: Double,
  ): Double {
    // Same rate and cache as the live engine: right after singing, the stems are already decoded.
    val rate = outputRate(context)
    val music = AudioIO.cachedPcm(context, instrumental, "studio-music", rate)
    val guide = AudioIO.cachedPcm(context, vocals, "studio-guide", rate)
    val take = AudioIO.decodeToPcm(context, voice, File(context.cacheDir, "render-voice.pcm"), rate, 1)
    try {
      val startFrame = (songStart.coerceAtLeast(0.0) * rate).toInt()
      val endFrame = minOf(music.frames, startFrame + take.frames + (1.5 * rate).toInt())
      if (endFrame <= startFrame) throw StudioException("Nothing to mix")
      // Positive offset = the take moves earlier (latency + the user's timing tweak).
      val shift = (offsetMs / 1000 * rate).toInt()
      val key = KeyShifter(rate).apply { setKey(mix.key) }
      val fx = VoiceFx(rate).apply {
        echo = mix.echo
        reverb = mix.reverb
      }
      val writer = AacWriter(out, rate, 2, 256_000)
      try {
        val block = 2048
        val buf = ShortArray(block * 2)
        val frame = FloatArray(2)
        var voiceFrame = shift
        var f = startFrame
        while (f < endFrame) {
          val count = minOf(block, endFrame - f)
          for (i in 0 until count) {
            for (c in 0 until 2) {
              val v = music.get(f + i, c) * mix.music + guide.get(f + i, c) * mix.guide
              buf[i * 2 + c] = (v.coerceIn(-1f, 1f) * 32767f).toInt().toShort()
            }
          }
          f += count
          val (outBuf, outN) = key.process(buf, count * 2)
          for (i in 0 until outN / 2) {
            val v = fx.process(take.get(voiceFrame, 0)) * mix.voice
            voiceFrame++
            for (c in 0 until 2) frame[c] = outBuf[i * 2 + c] / 32768f + v
            writer.writeFrame(frame)
          }
        }
      } finally {
        writer.close()
      }
      return writer.durationSec
    } finally {
      music.close()
      guide.close()
      take.close()
      take.file.delete()
    }
  }
}
