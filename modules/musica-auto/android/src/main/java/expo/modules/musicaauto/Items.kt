package expo.modules.musicaauto

import android.content.Context
import android.os.Bundle
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import org.json.JSONArray
import org.json.JSONObject

/** Converts JSON produced by the JS browse tree (src/auto/tree.ts) into Media3 items. */
object Items {
  const val STYLE_SUPPORTED = "android.media.browse.CONTENT_STYLE_SUPPORTED"
  const val STYLE_BROWSABLE = "android.media.browse.CONTENT_STYLE_BROWSABLE_HINT"
  const val STYLE_PLAYABLE = "android.media.browse.CONTENT_STYLE_PLAYABLE_HINT"
  const val STYLE_GROUP = "android.media.browse.CONTENT_STYLE_GROUP_TITLE_HINT"
  const val STYLE_LIST = 1
  const val STYLE_GRID = 2

  fun parseList(context: Context, json: String): List<MediaItem> {
    val arr = runCatching { JSONArray(json) }.getOrNull() ?: return emptyList()
    return (0 until arr.length()).mapNotNull { i -> arr.optJSONObject(i)?.let { fromJson(context, it) } }
  }

  fun parseOne(context: Context, json: String): MediaItem? =
    runCatching { JSONObject(json) }.getOrNull()?.let { fromJson(context, it) }

  private fun JSONObject.str(key: String): String? = if (isNull(key)) null else optString(key).ifEmpty { null }

  fun fromJson(context: Context, o: JSONObject): MediaItem? {
    val id = o.str("id") ?: return null
    val browsable = o.optBoolean("browsable", false)
    val extras = Bundle()
    o.str("group")?.let { extras.putString(STYLE_GROUP, it) }
    when (o.str("childStyle")) {
      "grid" -> {
        extras.putInt(STYLE_BROWSABLE, STYLE_GRID)
        extras.putInt(STYLE_PLAYABLE, STYLE_GRID)
      }
      "list" -> {
        extras.putInt(STYLE_BROWSABLE, STYLE_LIST)
        extras.putInt(STYLE_PLAYABLE, STYLE_LIST)
      }
    }
    val type = when (o.str("type")) {
      "album" -> MediaMetadata.MEDIA_TYPE_ALBUM
      "artist" -> MediaMetadata.MEDIA_TYPE_ARTIST
      "playlist" -> MediaMetadata.MEDIA_TYPE_PLAYLIST
      "track" -> MediaMetadata.MEDIA_TYPE_MUSIC
      else -> if (browsable) MediaMetadata.MEDIA_TYPE_FOLDER_MIXED else MediaMetadata.MEDIA_TYPE_MUSIC
    }
    val meta = MediaMetadata.Builder()
      .setTitle(o.str("title") ?: "")
      .setSubtitle(o.str("subtitle"))
      .setArtist(o.str("artist") ?: o.str("subtitle"))
      .setAlbumTitle(o.str("album"))
      .setArtworkUri(ArtworkProvider.uriFor(context.packageName, o.str("artwork")))
      .setIsBrowsable(browsable)
      .setIsPlayable(o.optBoolean("playable", false))
      .setMediaType(type)
      .setExtras(extras)
      .build()
    return MediaItem.Builder().setMediaId(id).setMediaMetadata(meta).build()
  }
}
