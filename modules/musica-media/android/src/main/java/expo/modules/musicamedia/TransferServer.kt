package expo.modules.musicamedia

import fi.iki.elonen.NanoHTTPD
import java.io.File
import java.net.Inet4Address
import java.net.NetworkInterface

/**
 * Minimal LAN server for Wi-Fi transfer: GET / serves the upload page; PUT /upload?name=…
 * streams the request body into [dir] and reports the file.
 */
class TransferServer(
  port: Int,
  private val dir: File,
  private val page: String,
  private val onUpload: (name: String, path: String, size: Long) -> Unit,
) : NanoHTTPD(port) {

  override fun serve(session: IHTTPSession): Response {
    return try {
      when {
        session.method == Method.GET && (session.uri == "/" || session.uri == "/index.html") ->
          newFixedLengthResponse(Response.Status.OK, "text/html; charset=utf-8", page)
        session.method == Method.PUT && session.uri == "/upload" -> receive(session)
        else -> newFixedLengthResponse(Response.Status.NOT_FOUND, "text/plain", "Not found")
      }
    } catch (e: Exception) {
      newFixedLengthResponse(Response.Status.INTERNAL_ERROR, "text/plain", e.message ?: "Error")
    }
  }

  private fun receive(session: IHTTPSession): Response {
    val length = session.headers["content-length"]?.toLongOrNull()
      ?: return newFixedLengthResponse(Response.Status.LENGTH_REQUIRED, "text/plain", "Length required")
    val name = sanitize(session.parameters["name"]?.firstOrNull() ?: "upload")
    dir.mkdirs()
    val file = File(dir, "${System.nanoTime()}-$name")
    val input = session.inputStream
    val buffer = ByteArray(256 * 1024)
    var left = length
    file.outputStream().use { out ->
      while (left > 0) {
        val n = input.read(buffer, 0, minOf(buffer.size.toLong(), left).toInt())
        if (n < 0) break
        out.write(buffer, 0, n)
        left -= n
      }
    }
    if (left > 0) {
      file.delete()
      return newFixedLengthResponse(Response.Status.BAD_REQUEST, "text/plain", "Upload interrupted")
    }
    onUpload(name, file.absolutePath, length)
    return newFixedLengthResponse(Response.Status.OK, "application/json", "{\"ok\":true}")
  }

  private fun sanitize(name: String): String =
    name.substringAfterLast('/').substringAfterLast('\\').replace(Regex("[^\\p{L}\\p{N} ._()\\-&,'\\[\\]]"), "_")
      .take(180).ifBlank { "upload" }

  companion object {
    /** IPv4 address on Wi-Fi/Ethernet, or null when offline. */
    fun lanAddress(): String? {
      val candidates = NetworkInterface.getNetworkInterfaces()?.toList().orEmpty()
        .filter { it.isUp && !it.isLoopback && !it.isVirtual }
        .sortedBy { if (it.name.startsWith("wlan")) 0 else if (it.name.startsWith("eth")) 1 else 2 }
      for (iface in candidates) {
        for (addr in iface.inetAddresses.toList()) {
          if (addr is Inet4Address && !addr.isLoopbackAddress && addr.isSiteLocalAddress) return addr.hostAddress
        }
      }
      return null
    }
  }
}
