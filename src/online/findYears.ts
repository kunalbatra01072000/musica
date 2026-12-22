import { openDb } from '../db/client';
import { UNKNOWN_ALBUM, UNKNOWN_ARTIST } from '../db/repos/library';
import {
  setAlbumYearIfMissing,
  setTrackYearIfMissing,
  undatedArtistSongs,
} from '../db/repos/remix';
import { toast } from '../store/toast';
import { ensureOnline, runBulk } from './apply';
import { albumYear, songYear } from './years';

/**
 * Looks up release years for an artist's undated songs on MusicBrainz and saves them as edits
 * (tags stay as they are; "Reset to original" clears them). Albums first, then loose songs.
 * Returns how many songs got a year.
 */
export async function findReleaseYears(artistId: number, artistName: string): Promise<number> {
  if (!(await ensureOnline())) return 0;
  const db = await openDb();
  const songs = await undatedArtistSongs(db, artistId);
  if (!songs.length) {
    toast('Every song already has a year', 'checkmark-circle');
    return 0;
  }
  const albums = new Map<number, { title: string; artist: string; songs: number[] }>();
  const loose: typeof songs = [];
  for (const s of songs) {
    if (s.albumId !== null && s.album && s.album !== UNKNOWN_ALBUM) {
      const a = albums.get(s.albumId) ?? {
        title: s.album,
        artist: s.albumArtist && s.albumArtist !== UNKNOWN_ARTIST ? s.albumArtist : artistName,
        songs: [],
      };
      a.songs.push(s.id);
      albums.set(s.albumId, a);
    } else loose.push(s);
  }
  let dated = 0;
  // Lookups that failed (MusicBrainz busy or offline), as opposed to "no match".
  let failed = 0;
  const datedAlbums = new Set<number>();
  type Item =
    { kind: 'album'; id: number } | { kind: 'song'; id: number; title: string; artist: string };
  const items: Item[] = [
    ...[...albums.keys()].map((id): Item => ({ kind: 'album', id })),
    ...loose.map((s): Item => ({
      kind: 'song',
      id: s.id,
      title: s.title,
      artist: s.artist ?? artistName,
    })),
  ];
  const run = (list: Item[]) =>
    runBulk(
      'Finding release years',
      list,
      async (it) => {
        try {
          if (it.kind === 'album') {
            const a = albums.get(it.id)!;
            const y = await albumYear(a.title, a.artist);
            if (y === null) return false;
            await setAlbumYearIfMissing(db, it.id, y);
            datedAlbums.add(it.id);
            dated += a.songs.length;
            return true;
          }
          const y = await songYear(it.title, it.artist);
          if (y === null) return false;
          await setTrackYearIfMissing(db, it.id, y);
          dated++;
          return true;
        } catch (e) {
          failed++;
          throw e;
        }
      },
      { icon: 'calendar' },
    );
  const first = await run(items);
  // Albums MusicBrainz doesn't know (often a playlist-made "album"): date their songs one by one.
  if (!first.cancelled) {
    const rest = songs.filter(
      (s) => s.albumId !== null && albums.has(s.albumId) && !datedAlbums.has(s.albumId),
    );
    if (rest.length)
      await run(
        rest.map((s) => ({
          kind: 'song',
          id: s.id,
          title: s.title,
          artist: s.artist ?? artistName,
        })),
      );
  }
  if (failed && !dated)
    toast('MusicBrainz is busy right now. Try again in a few minutes', 'cloud-offline');
  else if (failed)
    toast(
      `Found years for ${dated} of ${songs.length} songs. MusicBrainz was busy for some, try again later`,
      'calendar',
    );
  else
    toast(
      dated ? `Found years for ${dated} of ${songs.length} songs` : 'No release years found',
      dated ? 'calendar' : 'help-circle',
    );
  return dated;
}
