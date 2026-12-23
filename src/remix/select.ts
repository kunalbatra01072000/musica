import type { EraSong } from '../db/repos/remix';
import { type TrackRow, UNKNOWN_ALBUM } from '../db/repos/library';

export interface Era {
  song: EraSong;
  /** "2012 · Red" (or just the year). */
  caption: string;
}

/** Most eras in one evolution remix. */
export const MAX_ERAS = 10;

/**
 * One song per era of an artist's career, oldest first. Eras are albums, unless an album spans
 * years (a compilation, a catch-all "Singles" album): then its songs go by year, like songs
 * without an album. The pick per era is the song you play most (favorites count extra).
 * With more eras than fit, keeps the first and last and spreads the rest evenly.
 */
export function pickEras(songs: EraSong[], max = MAX_ERAS): Era[] {
  const albumName = (s: EraSong) => (s.album && s.album !== UNKNOWN_ALBUM ? s.album : null);
  const albumYears = new Map<number, number[]>();
  for (const s of songs)
    if (albumName(s) && s.albumId !== null)
      albumYears.set(s.albumId, [...(albumYears.get(s.albumId) ?? []), s.year]);
  const isEra = (s: EraSong) => {
    const ys = s.albumId !== null && albumName(s) ? albumYears.get(s.albumId) : undefined;
    return !!ys && Math.max(...ys) - Math.min(...ys) <= 1;
  };
  const groups = new Map<string, EraSong[]>();
  for (const s of songs) {
    const key = isEra(s) ? `a${s.albumId}` : `y${s.year}`;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  const eras = [...groups.values()]
    .map((g) => {
      const year = Math.min(...g.map((s) => s.year));
      const best = [...g].sort(
        (a, b) => b.playCount + b.favorite * 5 - (a.playCount + a.favorite * 5) || a.id - b.id,
      )[0]!;
      const album = isEra(best) ? albumName(best) : null;
      return { song: best, year, caption: album ? `${year} · ${album}` : String(year) };
    })
    .sort((a, b) => a.year - b.year || a.caption.localeCompare(b.caption));
  if (eras.length <= max) return eras.map(({ song, caption }) => ({ song, caption }));
  const picked: typeof eras = [];
  for (let i = 0; i < max; i++) picked.push(eras[Math.round((i * (eras.length - 1)) / (max - 1))]!);
  return picked.map(({ song, caption }) => ({ song, caption }));
}

/** An artist qualifies with at least three dated songs over two or more years. */
export const canEvolve = (songs: EraSong[]) =>
  songs.length >= 3 && new Set(songs.map((s) => s.year)).size >= 2;

const knownAlbum = (s: EraSong) => !!s.album && s.album !== UNKNOWN_ALBUM && s.albumId !== null;

/**
 * Songs that can stand in for an era's pick: the artist's other songs from the same album or the
 * same year, not already in the remix. Same album first, then most played.
 */
export function eraAlternatives(songs: EraSong[], pick: EraSong, taken: Set<number>): EraSong[] {
  const sameAlbum = (s: EraSong) => knownAlbum(pick) && s.albumId === pick.albumId;
  return songs
    .filter((s) => !taken.has(s.id) && s.id !== pick.id && (sameAlbum(s) || s.year === pick.year))
    .sort(
      (a, b) =>
        Number(sameAlbum(b)) - Number(sameAlbum(a)) ||
        b.playCount + b.favorite * 5 - (a.playCount + a.favorite * 5) ||
        a.id - b.id,
    );
}

/** "2012 · Red", or just the year for songs without a known album. */
export const eraCaption = (song: EraSong) =>
  knownAlbum(song) ? `${song.year} · ${song.album}` : String(song.year);

/** The caption a swapped-in song shows: its era's when from the same album, else its own. */
export function swapCaption(song: EraSong, era: Era): string {
  if (knownAlbum(song) && song.albumId === era.song.albumId) return era.caption;
  return eraCaption(song);
}

/** Most songs in one remix. */
export const MAX_SONGS = 25;

/**
 * The songs of an album remix, in album order: songs long enough to mix (no interludes, skits
 * or audiobook chapters, and not remixes); a long album keeps its most played songs.
 */
export function albumRemixSongs<
  T extends Pick<TrackRow, 'id' | 'duration' | 'longForm' | 'playCount'>,
>(tracks: T[], remixes: Set<number>): T[] {
  const ok = tracks.filter((t) => !remixes.has(t.id) && !t.longForm && t.duration >= 45);
  if (ok.length <= MAX_SONGS) return ok;
  const keep = new Set(
    [...ok]
      .sort((a, b) => b.playCount - a.playCount)
      .slice(0, MAX_SONGS)
      .map((t) => t.id),
  );
  return ok.filter((t) => keep.has(t.id));
}
