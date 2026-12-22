package expo.modules.musicamedia

import android.net.Uri
import android.os.Bundle
import android.view.WindowManager
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

private fun pathOf(uriOrPath: String): String =
  if (uriOrPath.startsWith("file://")) Uri.parse(uriOrPath).path ?: uriOrPath.removePrefix("file://") else uriOrPath

/** Audio decoding for on-device analysis, plus the Wi-Fi transfer server. See src/native/media.ts. */
class MusicaMediaModule : Module() {
  private var server: TransferServer? = null

  override fun definition() = ModuleDefinition {
    Name("MusicaMedia")

    Events("onUpload")

    AsyncFunction("decodePcm") { uri: String, outPath: String, start: Double, duration: Double, format: String ->
      val ctx = appContext.reactContext ?: throw CodedException("No context")
      val parsed = if (uri.contains("://")) Uri.parse(uri) else Uri.fromFile(File(uri))
      PcmDecoder.decode(ctx, parsed, File(pathOf(outPath)), start, duration, format).toDouble()
    }

    AsyncFunction("remixFeatures") { pcmPath: String, outPath: String ->
      Features.extract(File(pathOf(pcmPath)), File(pathOf(outPath))).toDouble()
    }

    Function("lanAddress") {
      TransferServer.lanAddress()
    }

    AsyncFunction("startServer") { port: Int, dir: String, page: String ->
      server?.stop()
      val s = TransferServer(port, File(pathOf(dir)), page) { name, path, size ->
        sendEvent("onUpload", Bundle().apply {
          putString("name", name)
          putString("uri", "file://$path")
          putDouble("size", size.toDouble())
        })
      }
      s.start(5000, false)
      server = s
      mapOf("ip" to TransferServer.lanAddress(), "port" to s.listeningPort)
    }

    Function("stopServer") {
      server?.stop()
      server = null
    }

    Function("setKeepAwake") { on: Boolean ->
      val activity = appContext.currentActivity ?: return@Function
      activity.runOnUiThread {
        if (on) activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      }
    }

    OnDestroy {
      server?.stop()
      server = null
    }
  }
}
