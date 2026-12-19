package expo.modules.musicaauto

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import java.io.File
import java.io.FileNotFoundException

/** Read-only access to `files/artwork/<name>` so Android Auto (another process) can show covers. */
class ArtworkProvider : ContentProvider() {
  override fun onCreate() = true

  override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
    if (mode != "r") throw SecurityException("Artwork is read-only")
    val name = uri.lastPathSegment ?: throw FileNotFoundException()
    if (!SAFE_NAME.matches(name)) throw FileNotFoundException()
    val dir = File(context?.filesDir ?: throw FileNotFoundException(), "artwork")
    val file = File(dir, name)
    if (!file.isFile) throw FileNotFoundException()
    return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
  }

  override fun getType(uri: Uri) = "image/jpeg"

  override fun query(
    uri: Uri,
    projection: Array<out String>?,
    selection: String?,
    selectionArgs: Array<out String>?,
    sortOrder: String?
  ): Cursor? = null

  override fun insert(uri: Uri, values: ContentValues?): Uri? = null

  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?) = 0

  override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?) = 0

  companion object {
    private val SAFE_NAME = Regex("^[\\w-]+\\.(jpg|jpeg|png)$")

    /** Maps a library path like `artwork/x.jpg` to this provider's URI. */
    fun uriFor(packageName: String, relPath: String?): Uri? {
      if (relPath.isNullOrEmpty()) return null
      val name = relPath.substringAfterLast('/')
      if (!SAFE_NAME.matches(name)) return null
      return Uri.parse("content://$packageName.musica.artwork/$name")
    }
  }
}
