package expo.modules.musicastudio

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import android.net.Uri
import java.io.File
import java.nio.FloatBuffer

/**
 * Splits a song into vocals and instrumental with the HT-Demucs vocals model (ONNX). 7.8 s
 * stereo segments at 44.1 kHz, overlapping by a quarter and cross-faded; the instrumental is the
 * song minus the vocals. Streams: only about one segment is held in memory.
 */
class Separator(private val context: Context) {
  companion object {
    const val RATE = 44100
    const val SEGMENT = 343_980
    private const val VOCALS_STEM = 3
  }

  @Volatile private var cancelled = false

  fun cancel() {
    cancelled = true
  }

  class Result(val vocals: File, val instrumental: File, val duration: Double)

  fun run(input: Uri, outDir: File, model: File, progress: (Double) -> Unit): Result {
    outDir.mkdirs()
    val pcmFile = File(context.cacheDir, "studio-separate.pcm")
    val vocalsFile = File(outDir, "vocals.m4a")
    val instrumentalFile = File(outDir, "instrumental.m4a")
    var pcm: PcmFile? = null
    var vocalsOut: AacWriter? = null
    var instOut: AacWriter? = null
    val env = OrtEnvironment.getEnvironment()
    var session: OrtSession? = null
    try {
      pcm = AudioIO.decodeToPcm(context, input, pcmFile, RATE, 2)
      val total = pcm.frames
      if (total == 0) throw StudioException("No audio found")
      progress(0.02)

      val opts = OrtSession.SessionOptions().apply {
        // Graph optimisation constant-folds the fp16 weights into fp32 copies: peak memory goes
        // from ~0.9 GB to ~4.6 GB and the OS kills the app, so run the graph as shipped.
        setOptimizationLevel(OrtSession.SessionOptions.OptLevel.NO_OPT)
        setCPUArenaAllocator(false)
        setMemoryPatternOptimization(false)
        // Half the cores (the big ones on most phones), leaving room for the UI and playback.
        setIntraOpNumThreads((Runtime.getRuntime().availableProcessors() / 2).coerceIn(2, 4))
      }
      session = env.createSession(model.absolutePath, opts)

      val seg = SEGMENT
      val transition = seg / 4
      val stride = seg - transition
      val chunks = maxOf(1, (total + stride - 1) / stride)
      val window = FloatArray(seg) { 1f }
      for (i in 0 until transition) {
        val f = i.toFloat() / (transition - 1)
        window[i] = f
        window[seg - 1 - i] = f
      }
      val input2 = FloatArray(2 * seg)
      val acc = FloatArray(2 * seg)
      val weight = FloatArray(seg)
      vocalsOut = AacWriter(vocalsFile, RATE, 2, 192_000)
      instOut = AacWriter(instrumentalFile, RATE, 2, 256_000)
      val vFrame = FloatArray(2)
      val iFrame = FloatArray(2)

      for (i in 0 until chunks) {
        if (cancelled) throw StudioException("Cancelled")
        val start = i * stride
        val len = minOf(seg, total - start)
        for (c in 0 until 2) for (j in 0 until seg) input2[c * seg + j] = if (j < len) pcm.get(start + j, c) else 0f
        val tensor = OnnxTensor.createTensor(env, FloatBuffer.wrap(input2), longArrayOf(1, 2, seg.toLong()))
        tensor.use {
          session.run(mapOf("mix" to tensor)).use { res ->
            val out = (res.get("stems").get() as OnnxTensor).floatBuffer
            for (c in 0 until 2) {
              val base = (VOCALS_STEM * 2 + c) * seg
              for (j in 0 until len) acc[c * seg + j] += out.get(base + j) * window[j]
            }
          }
        }
        for (j in 0 until len) weight[j] += window[j]

        // Everything before the next segment's start is final now.
        val last = i == chunks - 1
        val done = if (last) len else minOf(stride, len)
        for (j in 0 until done) {
          val w = maxOf(weight[j], 1e-8f)
          for (c in 0 until 2) {
            val v = acc[c * seg + j] / w
            vFrame[c] = v
            iFrame[c] = pcm.get(start + j, c) - v
          }
          vocalsOut.writeFrame(vFrame)
          instOut.writeFrame(iFrame)
        }
        if (!last) {
          for (c in 0 until 2) {
            System.arraycopy(acc, c * seg + stride, acc, c * seg, transition)
            java.util.Arrays.fill(acc, c * seg + transition, (c + 1) * seg, 0f)
          }
          System.arraycopy(weight, stride, weight, 0, transition)
          java.util.Arrays.fill(weight, transition, seg, 0f)
        }
        progress(0.02 + (i + 1).toDouble() / chunks * 0.96)
      }
      vocalsOut.close()
      instOut.close()
      progress(1.0)
      return Result(vocalsFile, instrumentalFile, total.toDouble() / RATE)
    } catch (e: Exception) {
      try {
        vocalsOut?.close()
      } catch (_: Exception) {
      }
      try {
        instOut?.close()
      } catch (_: Exception) {
      }
      vocalsFile.delete()
      instrumentalFile.delete()
      throw e
    } finally {
      session?.close()
      pcm?.close()
      pcmFile.delete()
    }
  }
}
