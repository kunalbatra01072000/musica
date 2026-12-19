package expo.modules.musicaauto

import android.app.PendingIntent
import android.os.Bundle
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.util.UnstableApi
import androidx.media3.session.LibraryResult
import androidx.media3.session.MediaLibraryService
import androidx.media3.session.MediaSession
import androidx.media3.session.SessionError
import com.google.common.collect.ImmutableList
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import androidx.core.content.ContextCompat
import java.util.concurrent.Executor

/** Media library for Android Auto. Browsing and playback are served by the app's JS code. */
@OptIn(UnstableApi::class)
class MusicaAutoService : MediaLibraryService() {
  private var session: MediaLibrarySession? = null
  private val searchCache = HashMap<String, List<MediaItem>>()
  private val mainExec: Executor by lazy { ContextCompat.getMainExecutor(this) }

  override fun onCreate() {
    super.onCreate()
    val player = AutoPlayer(mainLooper)
    val builder = MediaLibrarySession.Builder(this, player, Callback()).setId("musica-auto")
    packageManager.getLaunchIntentForPackage(packageName)?.let {
      builder.setSessionActivity(
        PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
      )
    }
    session = builder.build()
    AutoBridge.attachService(this, player)
  }

  override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaLibrarySession? = session

  // expo-audio already shows the playback notification and runs the foreground service.
  override fun onUpdateNotification(session: MediaSession, startInForegroundRequired: Boolean) = Unit

  override fun onDestroy() {
    AutoBridge.detachService(this)
    session?.let {
      it.player.release()
      it.release()
    }
    session = null
    super.onDestroy()
  }

  fun notifyLibraryChanged() {
    val s = session ?: return
    searchCache.clear()
    for (id in TABS) s.notifyChildrenChanged(id, 1, null)
  }

  private fun childrenOf(parentId: String, page: Int, pageSize: Int): ListenableFuture<List<MediaItem>> {
    if (parentId == ROOT) return Futures.immediateFuture(rootTabs())
    val json = AutoBridge.request("children") { putString("id", parentId) }
    return Futures.transform(json, { paginate(Items.parseList(this, it ?: "[]"), page, pageSize) }, mainExec)
  }

  private fun rootTabs(): List<MediaItem> = listOf(
    tab(HOME, "Home", "list"),
    tab(PLAYLISTS, "Playlists", "list"),
    tab(ALBUMS, "Albums", "grid"),
    tab(ARTISTS, "Artists", "list"),
  )

  private fun tab(id: String, title: String, style: String): MediaItem {
    val extras = Bundle()
    val hint = if (style == "grid") Items.STYLE_GRID else Items.STYLE_LIST
    extras.putInt(Items.STYLE_BROWSABLE, hint)
    extras.putInt(Items.STYLE_PLAYABLE, Items.STYLE_LIST)
    return MediaItem.Builder()
      .setMediaId(id)
      .setMediaMetadata(
        MediaMetadata.Builder()
          .setTitle(title)
          .setIsBrowsable(true)
          .setIsPlayable(false)
          .setMediaType(MediaMetadata.MEDIA_TYPE_FOLDER_MIXED)
          .setExtras(extras)
          .build()
      )
      .build()
  }

  private inner class Callback : MediaLibrarySession.Callback {
    override fun onGetLibraryRoot(
      session: MediaLibrarySession,
      browser: MediaSession.ControllerInfo,
      params: LibraryParams?
    ): ListenableFuture<LibraryResult<MediaItem>> {
      val extras = Bundle().apply {
        putBoolean(Items.STYLE_SUPPORTED, true)
        putInt(Items.STYLE_BROWSABLE, Items.STYLE_LIST)
        putInt(Items.STYLE_PLAYABLE, Items.STYLE_LIST)
      }
      val root = MediaItem.Builder()
        .setMediaId(ROOT)
        .setMediaMetadata(
          MediaMetadata.Builder()
            .setTitle("musica")
            .setIsBrowsable(true)
            .setIsPlayable(false)
            .setMediaType(MediaMetadata.MEDIA_TYPE_FOLDER_MIXED)
            .build()
        )
        .build()
      return Futures.immediateFuture(LibraryResult.ofItem(root, LibraryParams.Builder().setExtras(extras).build()))
    }

    override fun onGetChildren(
      session: MediaLibrarySession,
      browser: MediaSession.ControllerInfo,
      parentId: String,
      page: Int,
      pageSize: Int,
      params: LibraryParams?
    ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> =
      Futures.transform(
        childrenOf(parentId, page, pageSize),
        { LibraryResult.ofItemList(it ?: emptyList(), params) },
        mainExec
      )

    override fun onGetItem(
      session: MediaLibrarySession,
      browser: MediaSession.ControllerInfo,
      mediaId: String
    ): ListenableFuture<LibraryResult<MediaItem>> {
      if (mediaId == ROOT || mediaId in TABS) {
        val item = rootTabs().firstOrNull { it.mediaId == mediaId }
        if (item != null) return Futures.immediateFuture(LibraryResult.ofItem(item, null))
      }
      val json = AutoBridge.request("item") { putString("id", mediaId) }
      return Futures.transform(json, {
        val item = Items.parseOne(this@MusicaAutoService, it ?: "")
        if (item != null) LibraryResult.ofItem(item, null) else LibraryResult.ofError(SessionError.ERROR_BAD_VALUE)
      }, mainExec)
    }

    override fun onSearch(
      session: MediaLibrarySession,
      browser: MediaSession.ControllerInfo,
      query: String,
      params: LibraryParams?
    ): ListenableFuture<LibraryResult<Void>> {
      val json = AutoBridge.request("search") { putString("query", query) }
      json.addListener({
        val items = Items.parseList(this@MusicaAutoService, runCatching { json.get() }.getOrNull() ?: "[]")
        searchCache[query] = items
        session.notifySearchResultChanged(browser, query, items.size, params)
      }, mainExec)
      return Futures.immediateFuture(LibraryResult.ofVoid())
    }

    override fun onGetSearchResult(
      session: MediaLibrarySession,
      browser: MediaSession.ControllerInfo,
      query: String,
      page: Int,
      pageSize: Int,
      params: LibraryParams?
    ): ListenableFuture<LibraryResult<ImmutableList<MediaItem>>> {
      val cached = searchCache[query]
      val items: ListenableFuture<List<MediaItem>> = if (cached != null) {
        Futures.immediateFuture(cached)
      } else {
        Futures.transform(
          AutoBridge.request("search") { putString("query", query) },
          { Items.parseList(this@MusicaAutoService, it ?: "[]") },
          mainExec
        )
      }
      return Futures.transform(
        items,
        { LibraryResult.ofItemList(paginate(it ?: emptyList(), page, pageSize), params) },
        mainExec
      )
    }

    override fun onAddMediaItems(
      mediaSession: MediaSession,
      controller: MediaSession.ControllerInfo,
      mediaItems: MutableList<MediaItem>
    ): ListenableFuture<MutableList<MediaItem>> = Futures.immediateFuture(mediaItems)

    override fun onSetMediaItems(
      mediaSession: MediaSession,
      controller: MediaSession.ControllerInfo,
      mediaItems: MutableList<MediaItem>,
      startIndex: Int,
      startPositionMs: Long
    ): ListenableFuture<MediaSession.MediaItemsWithStartPosition> =
      Futures.immediateFuture(MediaSession.MediaItemsWithStartPosition(mediaItems, startIndex, startPositionMs))
  }

  companion object {
    const val ROOT = "root"
    const val HOME = "home"
    const val PLAYLISTS = "playlists"
    const val ALBUMS = "albums"
    const val ARTISTS = "artists"
    val TABS = listOf(HOME, PLAYLISTS, ALBUMS, ARTISTS)

    fun <T> paginate(items: List<T>, page: Int, pageSize: Int): List<T> {
      if (pageSize <= 0 || pageSize == Int.MAX_VALUE) return items
      val from = page.toLong() * pageSize
      if (from >= items.size) return emptyList()
      return items.subList(from.toInt(), minOf(items.size, from.toInt() + pageSize))
    }
  }
}
