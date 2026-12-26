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
 * without an album. Songs dated after their album's year (added to it later) are an era of
 * their own. The pick per era is the song you play most (favorites count extra).
 * With more eras than fit, keeps the first and last and spreads the rest evenly.
 */
export function pickEras(songs: EraSong[], max = MAX_ERAS): Era[] {
  const eras = eraGroups(songs);
  if (eras.length <= max) return eras.map(({ era }) => era);
  const picked: typeof eras = [];
  for (let i = 0; i < max; i++) picked.push(eras[Math.round((i * (eras.length - 1)) / (max - 1))]!);
  return picked.map(({ era }) => era);
}

interface EraGroup {
  era: Era;
  year: number;
  songs: EraSong[];
}

/** Every era of an artist's songs (see pickEras), oldest first. */
function eraGroups(songs: EraSong[]): EraGroup[] {
  const albumName = (s: EraSong) => (knownAlbum(s) ? s.album : null);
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
    const key = isEra(s) ? albumEraKey(s) : `y${s.year}`;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  return [...groups.values()]
    .map((g) => {
      const year = Math.min(...g.map((s) => s.year));
      const best = [...g].sort(
        (a, b) => b.playCount + b.favorite * 5 - (a.playCount + a.favorite * 5) || a.id - b.id,
      )[0]!;
      const album = isEra(best) ? albumName(best) : null;
      // A year of singles: "2019 · Single" / "2019 · Singles".
      const singles = g.every((s) => !!s.single)
        ? ` · ${g.length === 1 ? 'Single' : 'Singles'}`
        : '';
      return {
        era: { song: best, caption: album ? `${year} · ${album}` : `${year}${singles}` },
        year,
        songs: g,
      };
    })
    .sort((a, b) => a.year - b.year || a.era.caption.localeCompare(b.era.caption));
}

export interface MissingEra extends Era {
  /** Every song of the era was added after `since` (new albums or years since the remix). */
  isNew: boolean;
}

/**
 * A saved evolution's songs as eras, oldest first, one per era: songs whose years were edited
 * since it was made can land in the same era (or out of order), so it's re-grouped by the
 * current years, keeping the most played of an era's songs.
 */
export function keptEras(songs: EraSong[], picked: number[]): Era[] {
  const ids = new Set(picked);
  return eraGroups(songs).flatMap((g) => {
    const mine = g.songs
      .filter((s) => ids.has(s.id))
      .sort((a, b) => b.playCount + b.favorite * 5 - (a.playCount + a.favorite * 5) || a.id - b.id);
    return mine.length ? [{ song: mine[0]!, caption: g.era.caption }] : [];
  });
}

/**
 * Eras with none of their songs in `picked`: ones left out (more eras than fit, or removed), and
 * ones added to the library since the evolution was made (`since`, epoch ms).
 */
export function missingEras(songs: EraSong[], picked: number[], since?: number): MissingEra[] {
  const ids = new Set(picked);
  return eraGroups(songs)
    .filter((g) => !g.songs.some((s) => ids.has(s.id)))
    .map((g) => ({
      ...g.era,
      isNew: since !== undefined && g.songs.every((s) => (s.addedAt ?? 0) > since),
    }));
}

/** An era's year: the one its caption starts with ("2012 · Red"), else its song's. */
const eraYear = (e: Era) => Number(/^\d{4}/.exec(e.caption)?.[0] ?? e.song.year);

/**
 * Eras oldest first (stable, so same-year eras keep their order). An evolution's saved order can
 * go stale when its songs' years are edited later.
 */
export const sortEras = (eras: Era[]): Era[] =>
  eras
    .map((e, i) => ({ e, i }))
    .sort((a, b) => eraYear(a.e) - eraYear(b.e) || a.i - b.i)
    .map(({ e }) => e);

/** Adds an era to an evolution's songs, keeping them oldest first. */
export function insertEra(eras: Era[], era: Era): Era[] {
  const at = eras.findIndex((e) => eraYear(e) > eraYear(era));
  const next = [...eras];
  next.splice(at < 0 ? eras.length : at, 0, { song: era.song, caption: era.caption });
  return next;
}

/** An artist qualifies with at least three dated songs over two or more years. */
export const canEvolve = (songs: EraSong[]) =>
  songs.length >= 3 && new Set(songs.map((s) => s.year)).size >= 2;

/** On an album (not a single, nor without one). */
const knownAlbum = (s: EraSong) =>
  !!s.album && s.album !== UNKNOWN_ALBUM && s.albumId !== null && !s.single;

/**
 * An album era's key. Songs dated after their album's release year (added to it later, e.g. a
 * deluxe edition) are an era of their own year: "2026 · <album>" next to "2025 · <album>".
 */
const albumEraKey = (s: EraSong) =>
  s.albumYear != null && s.year > s.albumYear ? `a${s.albumId}y${s.year}` : `a${s.albumId}`;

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

/** "2012 · Red", "2019 · Single", or just the year for songs without a known album. */
export const eraCaption = (song: EraSong) =>
  knownAlbum(song)
    ? `${song.year} · ${song.album}`
    : song.single
      ? `${song.year} · Single`
      : String(song.year);

/** The caption a swapped-in song shows: its era's when from the same album era, else its own. */
export function swapCaption(song: EraSong, era: Era): string {
  if (knownAlbum(song) && albumEraKey(song) === albumEraKey(era.song)) return era.caption;
  return eraCaption(song);
}

/** Most songs in one remix. */
export const MAX_SONGS = 25;

/** Most songs in a medley (hooks only, so more fit). */
export const MAX_MEDLEY_SONGS = 40;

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
