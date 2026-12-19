import { trackArtists } from '../db/repos/artists';
import {
  getAlbum,
  getArtist,
  getTrack,
  moveTracksToAlbum,
  updateTracks,
} from '../db/repos/library';
import { addToPlaylist, getPlaylist } from '../db/repos/playlists';
import type { Db } from '../db/types';

/** Where songs imported from an album, artist or playlist screen should land. */
export type ImportDestination =
  | { kind: 'album'; albumId: number; name: string }
  | { kind: 'artist'; artistId: number; name: string }
  | { kind: 'playlist'; playlistId: number; name: string }
  /** Created when the first song lands; later songs of the same import join it. */
  | { kind: 'newAlbum'; name: string; albumId?: number }
  | { kind: 'newArtist'; name: string };

/**
 * Puts an imported (or already-imported duplicate) song into its destination.
 * Returns false when the destination no longer exists.
 */
export async function placeImported(
  db: Db,
  trackId: number,
  dest: ImportDestination,
): Promise<boolean> {
  const track = await getTrack(db, trackId);
  if (!track) return false;
  switch (dest.kind) {
    case 'newAlbum': {
      if (dest.albumId && (await getAlbum(db, dest.albumId)))
        return placeImported(db, trackId, {
          kind: 'album',
          albumId: dest.albumId,
          name: dest.name,
        });
      const from = track.albumId ? await getAlbum(db, track.albumId) : null;
      const { albumId } = await moveTracksToAlbum(db, [trackId], { newTitle: dest.name });
      dest.albumId = albumId;
      if (from?.artwork)
        await db.run(
          'UPDATE albums SET artwork_path = ?, palette = ? WHERE id = ? AND artwork_path IS NULL',
          [from.artwork, from.palette, albumId],
        );
      return true;
    }
    case 'newArtist': {
      if (track.artist !== dest.name) await updateTracks(db, [trackId], { artist: dest.name });
      return true;
    }
    case 'album': {
      const album = await getAlbum(db, dest.albumId);
      if (!album) return false;
      if (track.albumId === album.id) return true;
      const from = track.albumId ? await getAlbum(db, track.albumId) : null;
      await moveTracksToAlbum(db, [trackId], { albumId: album.id });
      // An album without a cover adopts the one embedded in the imported song.
      if (!album.artwork && from?.artwork)
        await db.run(
          'UPDATE albums SET artwork_path = ?, palette = ? WHERE id = ? AND artwork_path IS NULL',
          [from.artwork, from.palette, album.id],
        );
      return true;
    }
    case 'artist': {
      const artist = await getArtist(db, dest.artistId);
      if (!artist) return false;
      const credited = (await trackArtists(db, trackId)).some((a) => a.id === artist.id);
      if (!credited) await updateTracks(db, [trackId], { artist: artist.name });
      return true;
    }
    case 'playlist': {
      const playlist = await getPlaylist(db, dest.playlistId);
      if (!playlist || playlist.type !== 'manual') return false;
      const present = await db.get<{ x: number }>(
        'SELECT 1 AS x FROM playlist_tracks WHERE playlist_id = ? AND track_id = ?',
        [playlist.id, trackId],
      );
      if (!present) await addToPlaylist(db, playlist.id, [trackId]);
      return true;
    }
  }
}
