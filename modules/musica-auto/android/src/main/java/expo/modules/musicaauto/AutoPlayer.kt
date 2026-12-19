package expo.modules.musicaauto

import android.content.Context
import android.os.Looper
import android.os.SystemClock
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.SimpleBasePlayer
import androidx.media3.common.util.UnstableApi
import com.google.common.util.concurrent.Futures
import com.google.common.util.concurrent.ListenableFuture
import org.json.JSONObject

/** Now-playing state pushed from JS (src/auto/bridge.ts). `items` is a window of the queue. */
data class Snapshot(
  val items: List<MediaItem> = emptyList(),
  val durationsMs: List<Long> = emptyList(),
  val offset: Int = 0,
  val current: Int = 0,
  val playing: Boolean = false,
  val buffering: Boolean = false,
  val positionMs: Long = 0,
  val repeat: Int = Player.REPEAT_MODE_OFF,
  val shuffle: Boolean = false
) {
  companion object {
    fun parse(context: Context, json: String): Snapshot {
      val o = runCatching { JSONObject(json) }.getOrNull() ?: return Snapshot()
      val arr = o.optJSONArray("items")
      val items = mutableListOf<MediaItem>()
      val durations = mutableListOf<Long>()
      if (arr != null) {
        for (i in 0 until arr.length()) {
          val t = arr.optJSONObject(i) ?: continue
          t.put("playable", true)
          t.put("browsable", false)
          t.put("type", "track")
          Items.fromJson(context, t)?.let {
            items.add(it)
            durations.add((t.optDouble("duration", 0.0) * 1000).toLong())
          }
        }
      }
      return Snapshot(
        items = items,
        durationsMs = durations,
        offset = o.optInt("offset", 0),
        current = o.optInt("current", 0).coerceIn(0, (items.size - 1).coerceAtLeast(0)),
        playing = o.optBoolean("playing", false),
        buffering = o.optBoolean("buffering", false),
        positionMs = (o.optDouble("position", 0.0) * 1000).toLong(),
        repeat = when (o.optString("repeat")) {
          "one" -> Player.REPEAT_MODE_ONE
          "all" -> Player.REPEAT_MODE_ALL
          else -> Player.REPEAT_MODE_OFF
        },
        shuffle = o.optBoolean("shuffle", false)
      )
    }
  }
}

/**
 * Player facade for the Android Auto session. Audio is actually played by expo-audio in the
 * app; this mirrors its state and forwards every command to JS.
 */
@OptIn(UnstableApi::class)
class AutoPlayer(looper: Looper) : SimpleBasePlayer(looper) {
  private var snap = Snapshot()
  private var position = PositionSupplier.getConstant(0)
  private var suppressPlayUntil = 0L

  fun update(s: Snapshot) {
    snap = s
    position = PositionSupplier.getExtrapolating(s.positionMs, if (s.playing && !s.buffering) 1f else 0f)
    invalidateState()
  }

  override fun getState(): State {
    val b = State.Builder()
      .setAvailableCommands(COMMANDS)
      .setPlayWhenReady(snap.playing, Player.PLAY_WHEN_READY_CHANGE_REASON_USER_REQUEST)
      .setRepeatMode(snap.repeat)
      .setShuffleModeEnabled(snap.shuffle)
    if (snap.items.isEmpty()) return b.setPlaybackState(Player.STATE_IDLE).build()
    val playlist = snap.items.mapIndexed { i, item ->
      val ms = snap.durationsMs.getOrElse(i) { 0L }
      MediaItemData.Builder("${snap.offset + i}:${item.mediaId}")
        .setMediaItem(item)
        .setDurationUs(if (ms > 0) ms * 1000 else C.TIME_UNSET)
        .build()
    }
    return b.setPlaylist(playlist)
      .setCurrentMediaItemIndex(snap.current)
      .setPlaybackState(if (snap.buffering) Player.STATE_BUFFERING else Player.STATE_READY)
      .setContentPositionMs(position)
      .build()
  }

  private fun done(): ListenableFuture<*> = Futures.immediateVoidFuture()

  override fun handleSetPlayWhenReady(playWhenReady: Boolean): ListenableFuture<*> {
    if (!playWhenReady) AutoBridge.command("pause")
    // A play() right after choosing something to play is implied by that request.
    else if (SystemClock.elapsedRealtime() >= suppressPlayUntil) AutoBridge.command("play")
    snap = snap.copy(playing = playWhenReady)
    return done()
  }

  override fun handleSeek(mediaItemIndex: Int, positionMs: Long, seekCommand: Int): ListenableFuture<*> {
    val pos = if (positionMs == C.TIME_UNSET) 0L else positionMs
    when (seekCommand) {
      Player.COMMAND_SEEK_TO_NEXT, Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM -> AutoBridge.command("next")
      Player.COMMAND_SEEK_TO_PREVIOUS, Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM ->
        if (mediaItemIndex == snap.current) AutoBridge.command("seek") { putDouble("position", 0.0) }
        else AutoBridge.command("previous")
      Player.COMMAND_SEEK_TO_MEDIA_ITEM ->
        if (mediaItemIndex != snap.current) AutoBridge.command("jump") { putInt("index", snap.offset + mediaItemIndex) }
        else AutoBridge.command("seek") { putDouble("position", pos / 1000.0) }
      else -> AutoBridge.command("seek") { putDouble("position", pos / 1000.0) }
    }
    return done()
  }

  override fun handleSetRepeatMode(repeatMode: Int): ListenableFuture<*> {
    val mode = when (repeatMode) {
      Player.REPEAT_MODE_ONE -> "one"
      Player.REPEAT_MODE_ALL -> "all"
      else -> "off"
    }
    AutoBridge.command("repeat") { putString("mode", mode) }
    snap = snap.copy(repeat = repeatMode)
    return done()
  }

  override fun handleSetShuffleModeEnabled(shuffleModeEnabled: Boolean): ListenableFuture<*> {
    AutoBridge.command("shuffle") { putBoolean("enabled", shuffleModeEnabled) }
    snap = snap.copy(shuffle = shuffleModeEnabled)
    return done()
  }

  /** Called when the car picks something to play (browse item, voice search). */
  override fun handleSetMediaItems(mediaItems: MutableList<MediaItem>, startIndex: Int, startPositionMs: Long): ListenableFuture<*> {
    val item = mediaItems.getOrNull(if (startIndex == C.INDEX_UNSET) 0 else startIndex) ?: mediaItems.firstOrNull()
    val id = item?.mediaId.orEmpty()
    val query = item?.requestMetadata?.searchQuery?.toString()
    suppressPlayUntil = SystemClock.elapsedRealtime() + 2500
    when {
      id.isNotEmpty() && !id.startsWith("q:") -> AutoBridge.command("playId") { putString("id", id) }
      query != null -> AutoBridge.command("playSearch") { putString("query", query) }
      else -> AutoBridge.command("play")
    }
    return done()
  }

  // The queue is owned by the app; queue edits from the car are ignored.
  override fun handleAddMediaItems(index: Int, mediaItems: MutableList<MediaItem>) = done()
  override fun handleMoveMediaItems(fromIndex: Int, toIndex: Int, newIndex: Int) = done()
  override fun handleRemoveMediaItems(fromIndex: Int, toIndex: Int) = done()
  override fun handleReplaceMediaItems(fromIndex: Int, toIndex: Int, mediaItems: MutableList<MediaItem>) = done()
  override fun handlePrepare() = done()
  override fun handleRelease() = done()
  override fun handleStop(): ListenableFuture<*> {
    AutoBridge.command("pause")
    return done()
  }

  companion object {
    private val COMMANDS = Player.Commands.Builder()
      .addAll(
        Player.COMMAND_PLAY_PAUSE,
        Player.COMMAND_PREPARE,
        Player.COMMAND_STOP,
        Player.COMMAND_SEEK_TO_DEFAULT_POSITION,
        Player.COMMAND_SEEK_IN_CURRENT_MEDIA_ITEM,
        Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM,
        Player.COMMAND_SEEK_TO_PREVIOUS,
        Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM,
        Player.COMMAND_SEEK_TO_NEXT,
        Player.COMMAND_SEEK_TO_MEDIA_ITEM,
        Player.COMMAND_SET_REPEAT_MODE,
        Player.COMMAND_SET_SHUFFLE_MODE,
        Player.COMMAND_GET_CURRENT_MEDIA_ITEM,
        Player.COMMAND_GET_TIMELINE,
        Player.COMMAND_GET_METADATA,
        Player.COMMAND_SET_MEDIA_ITEM,
        Player.COMMAND_CHANGE_MEDIA_ITEMS,
        Player.COMMAND_RELEASE
      )
      .build()
  }
}
