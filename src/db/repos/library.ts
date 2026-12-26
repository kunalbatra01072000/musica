import type { Palette } from '../../lib/color';
import { compileRules, type SmartRules } from '../../playlists/rules';
import type { Db, Param } from '../types';
import { linkTrackArtists } from './artists';
import { replacedRemixTracks } from './remix';

export type { Palette };

export interface TrackRow {
  id: number;
  title: string;
  artist: string | null;
  artistId: number | null;
  album: string | null;
  albumId: number | null;
  albumArtist: string | null;
  /** Song artwork if set, else the album's. */
  artwork: string | null;
  palette: string | null;
  /** The song's own artwork override (null = uses the album artwork). */
  ownArtwork: string | null;
  duration: number;
  trackNo: number | null;
  discNo: number | null;
  year: number | null;
  composer: string | null;
  favorite: number;
  rating: number;
  playCount: number;
  lastPlayedAt: number | null;
  addedAt: number;
  filePath: string;
  format: string;
  originalName: string;
  bitrate: number | null;
  /** 1 when the track plays in long-form (audiobook) mode, computed from `longFormPref` or heuristics. */
  longForm: number;
  /** User override: null = automatic, 1 = always, 0 = never. */
  longFormPref: number | null;
  /** Saved position (seconds) for long-form tracks. */
  resumePosition: number | null;
  /** Loudness (LUFS) for volume levelling: from ReplayGain tags or measured; null until known. */
  loudness?: number | null;
  albumLoudness?: number | null;
}

export interface AlbumRow {
  id: number;
  title: string;
  albumArtist: string | null;
  albumArtistId: number | null;
  year: number | null;
  artwork: string | null;
  palette: string | null;
  trackCount: number;
  duration: number;
  addedAt: number;
  /** Singles and EPs are listed apart from albums (see RELEASE_TYPE_SQL). */
  releaseType: ReleaseType;
  /** Pinned to the top of the Library (when), or null. */
  pinnedAt: number | null;
}

export type ReleaseType = 'album' | 'single' | 'ep';

export interface ArtistRow {
  id: number;
  name: string;
  trackCount: number;
  albumCount: number;
  /** The artist's own image if set, else one of their album covers. */
  artwork: string | null;
  ownArtwork: string | null;
  /** Pinned to the top of the Library (when), or null. */
  pinnedAt: number | null;
}

export interface GenreRow {
  id: number;
  name: string;
  trackCount: number;
  artwork: string | null;
}

/** Tracks at least this long play in long-form mode automatically. */
export const LONG_FORM_SECONDS = 20 * 60;
export const LONG_FORM_GENRES = [
  'audiobook',
  'audiobooks',
  'podcast',
  'podcasts',
  'spoken word',
  'speech',
];

const LONG_FORM_SQL = `CASE
    WHEN t.long_form IS NOT NULL THEN t.long_form
    WHEN t.duration >= ${LONG_FORM_SECONDS} THEN 1
    WHEN lower(t.original_name) LIKE '%.m4b' THEN 1
    WHEN EXISTS (SELECT 1 FROM track_genres tg JOIN genres g ON g.id = tg.genre_id
      WHERE tg.track_id = t.id AND g.name_key IN (${LONG_FORM_GENRES.map((g) => `'${g}'`).join(', ')})) THEN 1
    ELSE 0 END`;

export const TRACK_SELECT = `
  SELECT t.id, t.title, t.duration, t.track_no AS trackNo, t.disc_no AS discNo, t.year,
    t.composer, t.favorite, t.rating, t.play_count AS playCount, t.last_played_at AS lastPlayedAt,
    t.added_at AS addedAt, t.file_path AS filePath, t.format, t.original_name AS originalName,
    t.bitrate, t.artist_id AS artistId, ar.name AS artist, t.album_id AS albumId, al.title AS album,
    aa.name AS albumArtist, COALESCE(t.artwork_path, al.artwork_path) AS artwork,
    CASE WHEN t.artwork_path IS NOT NULL THEN t.palette ELSE al.palette END AS palette,
    t.artwork_path AS ownArtwork,
    ${LONG_FORM_SQL} AS longForm, t.long_form AS longFormPref, t.resume_position AS resumePosition,
    t.loudness, t.album_loudness AS albumLoudness
  FROM tracks t
  LEFT JOIN artists ar ON ar.id = t.artist_id
  LEFT JOIN albums al ON al.id = t.album_id
  LEFT JOIN artists aa ON aa.id = al.album_artist_id`;

export const normKey = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Remixes only play when asked for (their page, Home, the Remixes playlist, voice "play my …
 * remix"). Everything that picks songs on its own (moods, radio, autoplay, special albums, smart
 * playlists, shuffle all, the car) leaves them out with this SQL condition or `withoutRemixes`.
 */
export const NOT_REMIX = 't.id NOT IN (SELECT track_id FROM remixes)';

/** A rendered remix (its file is remix-<uuid>.m4a; the name can't be edited). */
export const isRemixRow = (t: Pick<TrackRow, 'originalName'> | null | undefined) =>
  !!t?.originalName?.startsWith('remix-');

/** `tracks` without remixes, unless every one of them is a remix (a list of remixes on purpose). */
export function withoutRemixes<T extends Pick<TrackRow, 'originalName'>>(tracks: T[]): T[] {
  const songs = tracks.filter((t) => !isRemixRow(t));
  return songs.length ? songs : tracks;
}
export const albumKey = (title: string, albumArtist: string) =>
  `${normKey(title)}\u0001${normKey(albumArtist)}`;
/** Key of a song's own single (no album): unique, so same-titled songs never share a release. */
const ownAlbumKey = (title: string, albumArtist: string, id: number | string) =>
  `${albumKey(title, albumArtist)}\u0002${id}`;

export const UNKNOWN_ARTIST = 'Unknown Artist';
export const UNKNOWN_ALBUM = 'Unknown Album';

/** No album: a song without an album tag (or set to "Unknown Album") is its own single. */
export const isNoAlbum = (title: string | null | undefined) =>
  !title?.trim() || normKey(title) === normKey(UNKNOWN_ALBUM);

const lowerTitle = (al: string) => `lower(trim(${al}.title))`;
/**
 * Release type of album `al`: the user's choice (single_pref), else "… - EP" / "… - Single"
 * titles, songs imported without an album, and one-song releases named after their song.
 * In a select grouped by album over its songs `t`, pass `grouped` to use the group's count and
 * title instead of looking the album's songs up again.
 */
export const releaseTypeSql = (al: string, grouped?: string) => {
  const oneSong = grouped
    ? `COUNT(${grouped}.id) = 1
      AND (MIN(lower(trim(${grouped}.title))) = ${lowerTitle(al)}
        OR substr(MIN(lower(trim(${grouped}.title))), 1, length(${lowerTitle(al)}) + 2) = ${lowerTitle(al)} || ' (')`
    : `(SELECT COUNT(*) FROM tracks x WHERE x.album_id = ${al}.id) = 1
      AND EXISTS (SELECT 1 FROM tracks x WHERE x.album_id = ${al}.id
        AND (lower(trim(x.title)) = ${lowerTitle(al)}
          OR substr(lower(trim(x.title)), 1, length(${lowerTitle(al)}) + 2) = ${lowerTitle(al)} || ' ('))`;
  return `CASE
    WHEN ${al}.single_pref = 0 THEN 'album'
    WHEN ${lowerTitle(al)} LIKE '% - ep' OR ${lowerTitle(al)} LIKE '%(ep)' OR ${lowerTitle(al)} LIKE '%[ep]' THEN 'ep'
    WHEN ${al}.single_pref = 1 OR ${lowerTitle(al)} LIKE '% - single' OR ${lowerTitle(al)} LIKE '%(single)'
      OR ${lowerTitle(al)} LIKE '%[single]' THEN 'single'
    WHEN ${oneSong} THEN 'single'
    ELSE 'album' END`;
};

// ---------- Upserts ----------

export async function upsertArtist(db: Db, name: string): Promise<number> {
  const key = normKey(name);
  const found = await db.get<{ id: number }>('SELECT id FROM artists WHERE name_key = ?', [key]);
  if (found) return found.id;
  return (await db.run('INSERT INTO artists (name, name_key) VALUES (?, ?)', [name.trim(), key]))
    .lastInsertRowId;
}

export async function upsertGenre(db: Db, name: string): Promise<number> {
  const key = normKey(name);
  const found = await db.get<{ id: number }>('SELECT id FROM genres WHERE name_key = ?', [key]);
  if (found) return found.id;
  return (await db.run('INSERT INTO genres (name, name_key) VALUES (?, ?)', [name.trim(), key]))
    .lastInsertRowId;
}

export interface AlbumUpsert {
  title: string;
  albumArtist: string;
  year?: number;
  addedAt: number;
  /** A new album is a single (a song released on its own, named after it). */
  single?: boolean;
  /**
   * The song's own release (a song without an album): always a new single, never shared with
   * another album or with another song of the same title.
   */
  own?: boolean;
}

export async function upsertAlbum(
  db: Db,
  a: AlbumUpsert,
): Promise<{ id: number; artwork: string | null; created: boolean }> {
  const key = a.own
    ? ownAlbumKey(a.title, a.albumArtist, `new${Math.random().toString(36).slice(2)}`)
    : albumKey(a.title, a.albumArtist);
  const found = a.own
    ? null
    : await db.get<{ id: number; artwork: string | null; year: number | null }>(
        'SELECT id, artwork_path AS artwork, year FROM albums WHERE album_key = ?',
        [key],
      );
  if (found) {
    if (!found.year && a.year)
      await db.run('UPDATE albums SET year = ? WHERE id = ?', [a.year, found.id]);
    return { id: found.id, artwork: found.artwork, created: false };
  }
  const artistId = await upsertArtist(db, a.albumArtist);
  const original = JSON.stringify({
    title: a.title,
    albumArtist: a.albumArtist,
    year: a.year ?? null,
    artwork: null,
  });
  const r = await db.run(
    'INSERT INTO albums (title, album_artist_id, year, album_key, original_meta, added_at, single_pref) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [
      a.title.trim(),
      artistId,
      a.year ?? null,
      key,
      original,
      a.addedAt,
      a.single || a.own ? 1 : null,
    ],
  );
  if (a.own)
    await db.run('UPDATE albums SET album_key = ? WHERE id = ?', [
      ownAlbumKey(a.title, a.albumArtist, r.lastInsertRowId),
      r.lastInsertRowId,
    ]);
  return { id: r.lastInsertRowId, artwork: null, created: true };
}

/** Renames a song's own single in place (keeping its cover, pin and original details). */
async function setOwnSingle(
  db: Db,
  albumId: number,
  title: string,
  albumArtist: string,
  year: number | null,
): Promise<void> {
  const artistId = await upsertArtist(db, albumArtist);
  await db.run(
    'UPDATE albums SET title = ?, album_artist_id = ?, year = ?, album_key = ?, single_pref = 1 WHERE id = ?',
    [title.trim(), artistId, year, ownAlbumKey(title, albumArtist, albumId), albumId],
  );
}

/** Pins an album or artist to the top of the Library's list, or unpins it. */
export async function setPinned(
  db: Db,
  kind: 'album' | 'artist',
  id: number,
  pinned: boolean,
  now = Date.now(),
): Promise<void> {
  await db.run(`UPDATE ${kind === 'album' ? 'albums' : 'artists'} SET pinned_at = ? WHERE id = ?`, [
    pinned ? now : null,
    id,
  ]);
}

export async function setAlbumArtwork(
  db: Db,
  albumId: number,
  path: string | null,
  palette: Palette | null,
  asOriginal = false,
): Promise<void> {
  await db.run('UPDATE albums SET artwork_path = ?, palette = ? WHERE id = ?', [
    path,
    palette ? JSON.stringify(palette) : null,
    albumId,
  ]);
  if (asOriginal) {
    const row = await db.get<{ original_meta: string }>(
      'SELECT original_meta FROM albums WHERE id = ?',
      [albumId],
    );
    const meta = JSON.parse(row?.original_meta ?? '{}');
    meta.artwork = path;
    meta.palette = palette;
    await db.run('UPDATE albums SET original_meta = ? WHERE id = ?', [
      JSON.stringify(meta),
      albumId,
    ]);
  }
}

/** Sets (or with `path` null, clears) the songs' own artwork, which overrides the album's. */
export async function setTrackArtwork(
  db: Db,
  ids: number[],
  path: string | null,
  palette: Palette | null,
): Promise<void> {
  const p = path && palette ? JSON.stringify(palette) : null;
  for (const id of ids)
    await db.run('UPDATE tracks SET artwork_path = ?, palette = ? WHERE id = ?', [path, p, id]);
}

/** Sets (or with `path` null, clears) an artist's image. */
export async function setArtistArtwork(
  db: Db,
  artistId: number,
  path: string | null,
  palette: Palette | null,
): Promise<void> {
  await db.run('UPDATE artists SET artwork_path = ?, palette = ? WHERE id = ?', [
    path,
    path && palette ? JSON.stringify(palette) : null,
    artistId,
  ]);
}

/** Renumbers an album's songs in the given order (DB only; "Reset to original" restores tags). */
export async function reorderAlbumTracks(
  db: Db,
  ordered: { id: number; discNo: number | null }[],
): Promise<void> {
  await db.tx(async () => {
    const perDisc = new Map<number | null, number>();
    for (const t of ordered) {
      const n = (perDisc.get(t.discNo) ?? 0) + 1;
      perDisc.set(t.discNo, n);
      await db.run('UPDATE tracks SET track_no = ?, disc_no = ? WHERE id = ?', [n, t.discNo, t.id]);
    }
  });
}

export interface TrackInsert {
  filePath: string;
  fileHash: string;
  originalName: string;
  format: string;
  size: number;
  duration: number;
  bitrate?: number;
  sampleRate?: number;
  title: string;
  artistId: number;
  albumId: number;
  trackNo?: number;
  discNo?: number;
  year?: number;
  composer?: string;
  addedAt: number;
  originalTags: OriginalTags;
  loudness?: number | null;
  albumLoudness?: number | null;
}

/** Tag values as read from the file — used by "Reset to original". */
export interface OriginalTags {
  title: string;
  artist: string;
  album: string;
  albumArtist: string;
  genres: string[];
  trackNo: number | null;
  discNo: number | null;
  year: number | null;
  composer: string | null;
}

export async function insertTrack(db: Db, t: TrackInsert): Promise<number> {
  const r = await db.run(
    `INSERT INTO tracks (file_path, file_hash, original_name, format, size, duration, bitrate, sample_rate,
      title, artist_id, album_id, track_no, disc_no, year, composer, added_at, original_tags,
      loudness, album_loudness)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      t.filePath,
      t.fileHash,
      t.originalName,
      t.format,
      t.size,
      t.duration,
      t.bitrate ?? null,
      t.sampleRate ?? null,
      t.title.trim(),
      t.artistId,
      t.albumId,
      t.trackNo ?? null,
      t.discNo ?? null,
      t.year ?? null,
      t.composer ?? null,
      t.addedAt,
      JSON.stringify(t.originalTags),
      t.loudness ?? null,
      t.albumLoudness ?? null,
    ],
  );
  await linkTrackArtists(db, r.lastInsertRowId);
  return r.lastInsertRowId;
}

export async function setTrackGenres(db: Db, trackId: number, names: string[]): Promise<void> {
  await db.run('DELETE FROM track_genres WHERE track_id = ?', [trackId]);
  for (const name of names) {
    if (!name.trim()) continue;
    const gid = await upsertGenre(db, name);
    await db.run('INSERT OR IGNORE INTO track_genres (track_id, genre_id) VALUES (?, ?)', [
      trackId,
      gid,
    ]);
  }
}

export async function addGenreToTracks(db: Db, trackIds: number[], name: string): Promise<void> {
  const gid = await upsertGenre(db, name);
  await db.tx(async () => {
    for (const id of trackIds)
      await db.run('INSERT OR IGNORE INTO track_genres (track_id, genre_id) VALUES (?, ?)', [
        id,
        gid,
      ]);
  });
}

export async function removeGenreFromTracks(
  db: Db,
  trackIds: number[],
  genreId: number,
): Promise<void> {
  await db.tx(async () => {
    for (const id of trackIds)
      await db.run('DELETE FROM track_genres WHERE track_id = ? AND genre_id = ?', [id, genreId]);
    await cleanupOrphans(db);
  });
}

export async function findTrackByHash(db: Db, hash: string): Promise<number | null> {
  return (
    (await db.get<{ id: number }>('SELECT id FROM tracks WHERE file_hash = ?', [hash]))?.id ?? null
  );
}

// ---------- Queries ----------

export type TrackSort =
  'title' | 'artist' | 'album' | 'addedAt' | 'playCount' | 'year' | 'duration';

const TRACK_ORDER: Record<TrackSort, string> = {
  title: 't.title COLLATE NOCASE ASC',
  artist: 'ar.name COLLATE NOCASE ASC, al.title COLLATE NOCASE, t.disc_no, t.track_no',
  album: 'al.title COLLATE NOCASE ASC, t.disc_no, t.track_no',
  addedAt: 't.added_at DESC',
  playCount: 't.play_count DESC, t.title COLLATE NOCASE',
  year: 't.year DESC NULLS LAST, al.title COLLATE NOCASE, t.disc_no, t.track_no',
  duration: 't.duration DESC',
};

export interface TrackFilter {
  favoritesOnly?: boolean;
  format?: string;
}

export function listTracks(
  db: Db,
  sort: TrackSort = 'title',
  filter: TrackFilter = {},
): Promise<TrackRow[]> {
  const where: string[] = [];
  const params: Param[] = [];
  if (filter.favoritesOnly) where.push('t.favorite = 1');
  if (filter.format) {
    where.push('t.format = ?');
    params.push(filter.format);
  }
  return db.all<TrackRow>(
    `${TRACK_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ${TRACK_ORDER[sort]}, t.id`,
    params,
  );
}

export function getTrack(db: Db, id: number): Promise<TrackRow | null> {
  return db.get<TrackRow>(`${TRACK_SELECT} WHERE t.id = ?`, [id]);
}

/** Returns tracks in the same order as `ids` (missing ids are skipped). */
export async function getTracksByIds(db: Db, ids: number[]): Promise<TrackRow[]> {
  if (!ids.length) return [];
  const rows: TrackRow[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    rows.push(
      ...(await db.all<TrackRow>(
        `${TRACK_SELECT} WHERE t.id IN (${chunk.map(() => '?').join(',')})`,
        chunk,
      )),
    );
  }
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter((r): r is TrackRow => !!r);
}

export function trackGenres(db: Db, trackId: number): Promise<{ id: number; name: string }[]> {
  return db.all(
    'SELECT g.id, g.name FROM track_genres tg JOIN genres g ON g.id = tg.genre_id WHERE tg.track_id = ? ORDER BY g.name',
    [trackId],
  );
}

export type AlbumSort = 'title' | 'artist' | 'year' | 'addedAt';
const ALBUM_ORDER: Record<AlbumSort, string> = {
  title: 'al.title COLLATE NOCASE',
  artist: 'aa.name COLLATE NOCASE, al.year',
  year: 'al.year DESC NULLS LAST, al.title COLLATE NOCASE',
  addedAt: 'al.added_at DESC',
};

const ALBUM_SELECT = `
  SELECT al.id, al.title, aa.name AS albumArtist, al.album_artist_id AS albumArtistId, al.year,
    al.artwork_path AS artwork, al.palette, al.added_at AS addedAt,
    COUNT(t.id) AS trackCount, COALESCE(SUM(t.duration), 0) AS duration,
    ${releaseTypeSql('al', 't')} AS releaseType, al.pinned_at AS pinnedAt
  FROM albums al
  JOIN tracks t ON t.album_id = al.id
  LEFT JOIN artists aa ON aa.id = al.album_artist_id`;

export function listAlbums(db: Db, sort: AlbumSort = 'title', limit?: number): Promise<AlbumRow[]> {
  // Pinned albums first (in the same order).
  return db.all<AlbumRow>(
    `${ALBUM_SELECT} GROUP BY al.id ORDER BY al.pinned_at IS NULL, ${ALBUM_ORDER[sort]}${limit ? ' LIMIT ?' : ''}`,
    limit ? [limit] : [],
  );
}

export function getAlbum(db: Db, id: number): Promise<AlbumRow | null> {
  return db.get<AlbumRow>(`${ALBUM_SELECT} WHERE al.id = ? GROUP BY al.id`, [id]);
}

export function albumTracks(db: Db, albumId: number): Promise<TrackRow[]> {
  return db.all<TrackRow>(
    `${TRACK_SELECT} WHERE t.album_id = ? ORDER BY COALESCE(t.disc_no, 1), COALESCE(t.track_no, 9999), t.title COLLATE NOCASE`,
    [albumId],
  );
}

/** Artist columns over `ta` (track_artists) joined to `t`: counts by each credited artist. */
const ARTIST_SELECT = `SELECT ar.id, ar.name, COUNT(t.id) AS trackCount, COUNT(DISTINCT t.album_id) AS albumCount,
      COALESCE(ar.artwork_path, (SELECT al.artwork_path FROM track_artists ta2
        JOIN tracks t2 ON t2.id = ta2.track_id JOIN albums al ON al.id = t2.album_id
        WHERE ta2.artist_id = ar.id AND al.artwork_path IS NOT NULL LIMIT 1)) AS artwork,
      ar.artwork_path AS ownArtwork, ar.pinned_at AS pinnedAt`;

export function listArtists(db: Db): Promise<ArtistRow[]> {
  return db.all<ArtistRow>(`
    ${ARTIST_SELECT}
    FROM artists ar JOIN track_artists ta ON ta.artist_id = ar.id JOIN tracks t ON t.id = ta.track_id
    GROUP BY ar.id ORDER BY ar.pinned_at IS NULL, ar.name COLLATE NOCASE`);
}

export function getArtist(db: Db, id: number): Promise<ArtistRow | null> {
  return db.get<ArtistRow>(
    `${ARTIST_SELECT}
     FROM artists ar LEFT JOIN track_artists ta ON ta.artist_id = ar.id LEFT JOIN tracks t ON t.id = ta.track_id
     WHERE ar.id = ? GROUP BY ar.id`,
    [id],
  );
}

export function artistTracks(db: Db, artistId: number): Promise<TrackRow[]> {
  return db.all<TrackRow>(
    `${TRACK_SELECT} WHERE t.id IN (SELECT track_id FROM track_artists WHERE artist_id = ?)
     ORDER BY t.play_count DESC, t.title COLLATE NOCASE`,
    [artistId],
  );
}

/** One page of `listAlbums` (Android Auto browses big libraries page by page). */
export function listAlbumsPage(
  db: Db,
  sort: AlbumSort,
  limit: number,
  offset: number,
): Promise<AlbumRow[]> {
  return db.all<AlbumRow>(
    `${ALBUM_SELECT} GROUP BY al.id ORDER BY al.pinned_at IS NULL, ${ALBUM_ORDER[sort]}, al.id LIMIT ? OFFSET ?`,
    [limit, offset],
  );
}

/** One page of `listArtists`. */
export function listArtistsPage(db: Db, limit: number, offset: number): Promise<ArtistRow[]> {
  return db.all<ArtistRow>(
    `${ARTIST_SELECT}
     FROM artists ar JOIN track_artists ta ON ta.artist_id = ar.id JOIN tracks t ON t.id = ta.track_id
     GROUP BY ar.id ORDER BY ar.pinned_at IS NULL, ar.name COLLATE NOCASE, ar.id LIMIT ? OFFSET ?`,
    [limit, offset],
  );
}

/** Albums containing tracks by the artist, or whose album artist is the artist. */
export function artistAlbums(db: Db, artistId: number): Promise<AlbumRow[]> {
  return db.all<AlbumRow>(
    `${ALBUM_SELECT}
     WHERE al.album_artist_id = ? OR al.id IN (SELECT t.album_id FROM tracks t
       JOIN track_artists ta ON ta.track_id = t.id WHERE ta.artist_id = ?)
     GROUP BY al.id ORDER BY al.year DESC NULLS LAST, al.title COLLATE NOCASE`,
    [artistId, artistId],
  );
}

export function listGenres(db: Db): Promise<GenreRow[]> {
  return db.all<GenreRow>(`
    SELECT g.id, g.name, COUNT(tg.track_id) AS trackCount,
      (SELECT al.artwork_path FROM track_genres tg2 JOIN tracks t ON t.id = tg2.track_id
        JOIN albums al ON al.id = t.album_id
        WHERE tg2.genre_id = g.id AND al.artwork_path IS NOT NULL LIMIT 1) AS artwork
    FROM genres g JOIN track_genres tg ON tg.genre_id = g.id
    GROUP BY g.id ORDER BY g.name COLLATE NOCASE`);
}

export function getGenre(db: Db, id: number): Promise<GenreRow | null> {
  return db.get<GenreRow>(
    `SELECT g.id, g.name, COUNT(tg.track_id) AS trackCount, NULL AS artwork
     FROM genres g LEFT JOIN track_genres tg ON tg.genre_id = g.id WHERE g.id = ? GROUP BY g.id`,
    [id],
  );
}

export function genreTracks(db: Db, genreId: number): Promise<TrackRow[]> {
  return db.all<TrackRow>(
    `${TRACK_SELECT} WHERE t.id IN (SELECT track_id FROM track_genres WHERE genre_id = ?)
     ORDER BY ar.name COLLATE NOCASE, al.title COLLATE NOCASE, t.disc_no, t.track_no`,
    [genreId],
  );
}

export function countTracks(db: Db): Promise<number> {
  return db.get<{ n: number }>('SELECT COUNT(*) AS n FROM tracks').then((r) => r?.n ?? 0);
}

export async function queryRules(
  db: Db,
  rules: SmartRules,
  seed = 0,
  now = Date.now(),
  { includeRemixes = false }: { includeRemixes?: boolean } = {},
): Promise<TrackRow[]> {
  const c = compileRules(rules, now, seed);
  const where = includeRemixes ? c.where : `(${c.where}) AND ${NOT_REMIX}`;
  return db.all<TrackRow>(
    `${TRACK_SELECT} WHERE ${where} ORDER BY ${c.orderBy}${c.limit ? ` LIMIT ${c.limit}` : ''}`,
    c.params,
  );
}

export async function countRules(db: Db, rules: SmartRules, now = Date.now()): Promise<number> {
  const c = compileRules({ ...rules, sort: undefined }, now);
  const sql = `SELECT COUNT(*) AS n FROM (SELECT t.id FROM tracks t
    LEFT JOIN artists ar ON ar.id = t.artist_id LEFT JOIN albums al ON al.id = t.album_id
    LEFT JOIN artists aa ON aa.id = al.album_artist_id WHERE (${c.where}) AND ${NOT_REMIX}${c.limit ? ` LIMIT ${c.limit}` : ''})`;
  return (await db.get<{ n: number }>(sql, c.params))?.n ?? 0;
}

// ---------- Mutations ----------

export async function setFavorite(db: Db, ids: number[], favorite: boolean): Promise<void> {
  await db.tx(async () => {
    for (const id of ids)
      await db.run('UPDATE tracks SET favorite = ? WHERE id = ?', [favorite ? 1 : 0, id]);
  });
}

/** Star rating 1–5, or 0 for none. Ratings live in the DB only, like other edits. */
export async function setRating(db: Db, ids: number[], rating: number): Promise<void> {
  const r = Math.max(0, Math.min(5, Math.round(rating)));
  if (!ids.length) return;
  await db.run(`UPDATE tracks SET rating = ? WHERE id IN (${ids.map(() => '?').join(',')})`, [
    r,
    ...ids,
  ]);
}

export async function recordPlay(
  db: Db,
  trackId: number,
  completed: boolean,
  at = Date.now(),
): Promise<void> {
  await recordPlayEvent(db, trackId, completed, at);
}

/** Logs a play (counted once per listen) and returns the event id. */
export async function recordPlayEvent(
  db: Db,
  trackId: number,
  completed: boolean,
  at = Date.now(),
): Promise<number> {
  return db.tx(async () => {
    const r = await db.run(
      'INSERT INTO play_events (track_id, played_at, completed) VALUES (?, ?, ?)',
      [trackId, at, completed ? 1 : 0],
    );
    await db.run('UPDATE tracks SET play_count = play_count + 1, last_played_at = ? WHERE id = ?', [
      at,
      trackId,
    ]);
    return r.lastInsertRowId;
  });
}

export async function markPlayCompleted(db: Db, eventId: number): Promise<void> {
  await db.run('UPDATE play_events SET completed = 1 WHERE id = ?', [eventId]);
}

/** Stores how long the play lasted (and whether it reached the end) when the track changes. */
export async function finishPlayEvent(
  db: Db,
  eventId: number,
  listened: number,
  completed: boolean,
): Promise<void> {
  await db.run('UPDATE play_events SET listened = ?, completed = MAX(completed, ?) WHERE id = ?', [
    Math.round(listened),
    completed ? 1 : 0,
    eventId,
  ]);
}

export async function updateDuration(db: Db, trackId: number, duration: number): Promise<void> {
  await db.run(
    'UPDATE tracks SET duration = ? WHERE id = ? AND (duration IS NULL OR duration <= 0)',
    [duration, trackId],
  );
}

/** Long-form override for tracks: null = automatic. */
export async function setLongForm(db: Db, ids: number[], pref: 0 | 1 | null): Promise<void> {
  await db.tx(async () => {
    for (const id of ids) await db.run('UPDATE tracks SET long_form = ? WHERE id = ?', [pref, id]);
  });
}

/** Remembers where a long-form track was left (null clears it, e.g. after finishing). */
export async function saveResumePosition(
  db: Db,
  trackId: number,
  position: number | null,
): Promise<void> {
  await db.run('UPDATE tracks SET resume_position = ? WHERE id = ?', [
    position === null ? null : Math.round(position),
    trackId,
  ]);
}

export interface TrackPatch {
  title?: string;
  artist?: string;
  album?: string;
  albumArtist?: string;
  trackNo?: number | null;
  discNo?: number | null;
  year?: number | null;
  composer?: string | null;
  genres?: string[];
}

/**
 * Applies a metadata edit to one or more tracks (bulk edit passes only the changed fields).
 * Changing a song's genres makes them yours: detection and online lookups no longer add or remove
 * any (tracks.genres_user), genres you removed are dismissed as suggestions for the song and ones
 * you added count as accepted. `reset` (Reset to original) skips that bookkeeping.
 */
export async function updateTracks(
  db: Db,
  ids: number[],
  patch: TrackPatch,
  { reset = false }: { reset?: boolean } = {},
): Promise<void> {
  const before = new Map((await getTracksByIds(db, ids)).map((t) => [t.id, t]));
  await db.tx(async () => {
    for (const id of ids) {
      const cur = await getTrack(db, id);
      if (!cur) continue;
      const sets: string[] = [];
      const params: Param[] = [];
      const set = (col: string, v: Param) => {
        sets.push(`${col} = ?`);
        params.push(v);
      };
      if (patch.title !== undefined && patch.title.trim()) set('title', patch.title.trim());
      if (patch.artist !== undefined)
        set('artist_id', await upsertArtist(db, patch.artist.trim() || UNKNOWN_ARTIST));
      const curAlbum =
        cur.albumId === null
          ? null
          : await db.get<{
              single: number | null;
              title: string;
              artist: string | null;
              year: number | null;
              n: number;
            }>(
              `SELECT al.single_pref AS single, al.title, aa.name AS artist, al.year,
                 (SELECT COUNT(*) FROM tracks x WHERE x.album_id = al.id) AS n
               FROM albums al LEFT JOIN artists aa ON aa.id = al.album_artist_id WHERE al.id = ?`,
              [cur.albumId],
            );
      const curSingle = curAlbum?.single === 1;
      // The song's own single (it's the only song on it): edited in place, never shared.
      const ownSingle = curSingle && curAlbum!.n === 1;
      if (patch.album !== undefined || patch.albumArtist !== undefined) {
        // Album artist follows the track artist when they were the same before the edit.
        const followArtist =
          patch.artist !== undefined && (!cur.albumArtist || cur.albumArtist === cur.artist);
        // No album: the song is its own single, named after it (as on import).
        const noAlbum =
          patch.album !== undefined ? isNoAlbum(patch.album) : !cur.album || isNoAlbum(cur.album);
        const songTitle = patch.title?.trim() || cur.title;
        const sameRelease =
          ownSingle &&
          (noAlbum ||
            patch.album === undefined ||
            normKey(patch.album) === normKey(curAlbum!.title));
        // A song's own single named after it keeps following its title.
        const title =
          noAlbum ||
          (sameRelease &&
            patch.album === undefined &&
            normKey(curAlbum!.title) === normKey(cur.title))
            ? songTitle
            : patch.album?.trim() || cur.album!;
        const albumArtist =
          patch.albumArtist?.trim() ||
          (followArtist ? patch.artist!.trim() : cur.albumArtist) ||
          cur.artist ||
          UNKNOWN_ARTIST;
        if (sameRelease) {
          await setOwnSingle(
            db,
            cur.albumId!,
            title,
            albumArtist,
            patch.year !== undefined ? patch.year : curAlbum!.year,
          );
        } else {
          const album = await upsertAlbum(db, {
            title,
            albumArtist,
            year: patch.year ?? cur.year ?? undefined,
            addedAt: Date.now(),
            single: patch.album === undefined && curSingle,
            own: noAlbum,
          });
          if (album.created && cur.albumId) {
            // Carry artwork over to the newly created album.
            const prev = await db.get<{ artwork_path: string | null; palette: string | null }>(
              'SELECT artwork_path, palette FROM albums WHERE id = ?',
              [cur.albumId],
            );
            if (prev?.artwork_path)
              await db.run('UPDATE albums SET artwork_path = ?, palette = ? WHERE id = ?', [
                prev.artwork_path,
                prev.palette,
                album.id,
              ]);
          }
          set('album_id', album.id);
        }
      } else if (
        ownSingle &&
        (patch.title !== undefined || patch.artist !== undefined || patch.year !== undefined)
      ) {
        // A song's own single follows its title, artist and year, unless the user gave the
        // release its own (a title, artist or year that no longer matched the song's).
        const al = curAlbum!;
        const title =
          patch.title?.trim() && normKey(al.title) === normKey(cur.title)
            ? patch.title.trim()
            : al.title;
        const artist =
          patch.artist !== undefined && (!al.artist || al.artist === cur.artist)
            ? patch.artist.trim() || UNKNOWN_ARTIST
            : al.artist || UNKNOWN_ARTIST;
        const year =
          patch.year !== undefined && (al.year === null || al.year === cur.year)
            ? patch.year
            : al.year;
        if (title !== al.title || artist !== al.artist || year !== al.year)
          await setOwnSingle(db, cur.albumId!, title, artist, year);
      }
      if (patch.trackNo !== undefined) set('track_no', patch.trackNo);
      if (patch.discNo !== undefined) set('disc_no', patch.discNo);
      if (patch.year !== undefined) set('year', patch.year);
      if (patch.composer !== undefined) set('composer', patch.composer?.trim() || null);
      if (sets.length)
        await db.run(`UPDATE tracks SET ${sets.join(', ')} WHERE id = ?`, [...params, id]);
      if (patch.artist !== undefined || patch.title !== undefined) await linkTrackArtists(db, id);
      if (patch.genres) {
        const had = reset ? [] : await trackGenres(db, id);
        await setTrackGenres(db, id, patch.genres);
        if (!reset) await markUserGenres(db, id, had, await trackGenres(db, id));
      }
    }
    await cleanupOrphans(db);
  });
  await afterEdit(db, before);
}

/**
 * After you changed a song's genres (safe inside db.tx): they're yours from now on, genres you
 * removed won't be suggested or added back, and ones you added are no longer pending suggestions.
 */
async function markUserGenres(
  db: Db,
  trackId: number,
  had: { name: string }[],
  now: { name: string }[],
): Promise<void> {
  const before = new Map(had.map((g) => [normKey(g.name), g.name]));
  const after = new Map(now.map((g) => [normKey(g.name), g.name]));
  const removed = [...before].filter(([k]) => !after.has(k));
  const added = [...after.keys()].filter((k) => !before.has(k));
  if (!removed.length && !added.length) return;
  await db.run('UPDATE tracks SET genres_user = 1 WHERE id = ?', [trackId]);
  for (const k of added)
    await db.run(
      "UPDATE genre_suggestions SET status = 'accepted' WHERE track_id = ? AND lower(name) = ?",
      [trackId, k],
    );
  for (const [k, name] of removed) {
    const r = await db.run(
      "UPDATE genre_suggestions SET status = 'dismissed' WHERE track_id = ? AND lower(name) = ?",
      [trackId, k],
    );
    if (!r.changes)
      await db.run(
        "INSERT OR IGNORE INTO genre_suggestions (track_id, name, score, status) VALUES (?, ?, 0, 'dismissed')",
        [trackId, name],
      );
  }
}

/** Compares songs before and after an edit and applies its side effects (see afterSongsEdited). */
async function afterEdit(db: Db, before: Map<number, TrackRow>): Promise<void> {
  const after = await getTracksByIds(db, [...before.keys()]);
  const songs: number[] = [];
  const identity: number[] = [];
  for (const t of after) {
    const b = before.get(t.id);
    if (!b) continue;
    const who = b.title !== t.title || b.artist !== t.artist || b.album !== t.album;
    if (who) identity.push(t.id);
    if (who || b.year !== t.year) songs.push(t.id);
  }
  await afterSongsEdited(db, songs, identity);
}

// ---------- Side effects of edits ----------

export interface SongsEdited {
  /** Songs whose title, artist, album or year changed. */
  songs: number[];
  /** Of those, songs that may now be a different song to online services (title, artist, album). */
  identity: number[];
}
const editListeners = new Set<(e: SongsEdited) => void>();

/** Called after songs' details are edited (to restart lookups, refresh remix lyrics…). */
export function onSongsEdited(fn: (e: SongsEdited) => void): () => void {
  editListeners.add(fn);
  return () => editListeners.delete(fn);
}

/**
 * After an edit: remixes made from the songs show their new titles, artists and eras, and what
 * was found online for the old title / artist / album (genres, lyrics, the lookup itself) is
 * dropped so it's looked up again. Online moods stay until a new lookup replaces them.
 */
export async function afterSongsEdited(db: Db, songs: number[], identity: number[]): Promise<void> {
  if (!songs.length) return;
  await refreshRemixChapters(db, songs);
  if (identity.length) await forgetSongLookups(db, identity);
  for (const fn of editListeners) fn({ songs, identity });
}

/** "2012 · Red" for a song now on another album or year (custom captions are kept). */
export function recaption(
  old: string,
  t: { year: number | null; album: string | null; releaseType: ReleaseType | null },
): string {
  const m = /^(\d{4})(?: · (.+))?$/.exec(old);
  if (!m) return old;
  const year = t.year ?? Number(m[1]);
  if (!m[2]) return String(year);
  if (m[2] === 'Single' || m[2] === 'Singles') return `${year} · ${m[2]}`;
  if (t.releaseType === 'single') return `${year} · Single`;
  return t.album && !isNoAlbum(t.album) ? `${year} · ${t.album}` : String(year);
}

/** Remix plans list each song's title, artist and (evolutions) era: they follow edits. */
async function refreshRemixChapters(db: Db, songIds: number[]): Promise<void> {
  const want = new Set(songIds);
  const remixes = await db.all<{ id: number; sources: string; plan: string }>(
    'SELECT id, sources, plan FROM remixes',
  );
  for (const r of remixes) {
    if (!(JSON.parse(r.sources) as number[]).some((x) => want.has(x))) continue;
    const plan = JSON.parse(r.plan) as {
      chapters: { trackId: number; title: string; artist: string | null; caption?: string }[];
    };
    let dirty = false;
    for (const c of plan.chapters) {
      if (!want.has(c.trackId)) continue;
      const t = await db.get<{
        title: string;
        artist: string | null;
        year: number | null;
        album: string | null;
        releaseType: ReleaseType;
      }>(
        `SELECT t.title, ar.name AS artist, COALESCE(t.year, al.year) AS year, al.title AS album,
           ${releaseTypeSql('al')} AS releaseType
         FROM tracks t LEFT JOIN artists ar ON ar.id = t.artist_id LEFT JOIN albums al ON al.id = t.album_id
         WHERE t.id = ?`,
        [c.trackId],
      );
      if (!t) continue;
      const caption = c.caption ? recaption(c.caption, t) : undefined;
      if (c.title !== t.title || c.artist !== t.artist || caption !== c.caption) {
        Object.assign(c, { title: t.title, artist: t.artist }, caption ? { caption } : {});
        dirty = true;
      }
    }
    if (dirty)
      await db.run('UPDATE remixes SET plan = ? WHERE id = ?', [JSON.stringify(plan), r.id]);
  }
}

/** Drops what online services said about songs (they now name another recording). */
async function forgetSongLookups(db: Db, ids: number[]): Promise<void> {
  for (const id of ids) {
    const row = await db.get<{ orig: string; online: string | null; mine: number }>(
      `SELECT t.original_tags AS orig, o.genres AS online, t.genres_user AS mine FROM tracks t
       LEFT JOIN track_online o ON o.track_id = t.id WHERE t.id = ?`,
      [id],
    );
    if (!row) continue;
    let tagged: string[] = [];
    let online: string[] = [];
    try {
      tagged = ((JSON.parse(row.orig) as { genres?: string[] }).genres ?? []).map(normKey);
      online = row.online && !row.mine ? (JSON.parse(row.online) as string[]) : [];
    } catch {
      // nothing to undo from malformed data
    }
    for (const name of online)
      if (!tagged.includes(normKey(name)))
        await db.run(
          'DELETE FROM track_genres WHERE track_id = ? AND genre_id IN (SELECT id FROM genres WHERE name_key = ?)',
          [id, normKey(name)],
        );
    await db.run('DELETE FROM track_online WHERE track_id = ?', [id]);
    await db.run('DELETE FROM lyrics_online WHERE track_id = ?', [id]);
    await db.run("DELETE FROM lyrics WHERE track_id = ? AND source = 'online'", [id]);
  }
  await db.run('DELETE FROM genres WHERE id NOT IN (SELECT DISTINCT genre_id FROM track_genres)');
}

export async function resetTracks(db: Db, ids: number[]): Promise<void> {
  for (const id of ids) {
    const row = await db.get<{ original_tags: string }>(
      'SELECT original_tags FROM tracks WHERE id = ?',
      [id],
    );
    if (!row) continue;
    const o = JSON.parse(row.original_tags) as OriginalTags;
    await updateTracks(
      db,
      [id],
      {
        title: o.title,
        artist: o.artist,
        album: o.album,
        albumArtist: o.albumArtist,
        trackNo: o.trackNo,
        discNo: o.discNo,
        year: o.year,
        composer: o.composer,
        genres: o.genres,
      },
      { reset: true },
    );
    // Genres and mood you picked are edits too: detection and lookups may fill them in again.
    await db.run('UPDATE tracks SET genres_user = 0, mood_user = NULL WHERE id = ?', [id]);
    await setTrackArtwork(db, [id], null, null);
  }
  // As on import: a song without an artist takes its album's artist.
  await fillArtistsFromAlbum(db);
}

/** What Undo needs to put a song back: its previous album row (recreated if it was removed). */
export interface AlbumMove {
  trackId: number;
  album: ({ id: number; album_key: string } & Record<string, Param>) | null;
  albumArtist: string | null;
}

export interface ReleasedSingle {
  trackId: number;
  albumId: number;
  filePath: string;
  /** False when the song's album had no cover either: read it from the file. */
  hasArtwork: boolean;
}

/**
 * Takes songs off their albums: each becomes its own single (named after the song, with its
 * year), as if it had been imported without an album; it keeps the cover it had. Songs that
 * already are their own single are skipped. `previous` undoes it with `undoAlbumMove`.
 */
export async function releaseAsSingles(
  db: Db,
  ids: number[],
): Promise<{ singles: ReleasedSingle[]; previous: AlbumMove[] }> {
  const before = new Map((await getTracksByIds(db, ids)).map((t) => [t.id, t]));
  const out = await db.tx(async () => {
    const rows = await getTracksByIds(db, ids);
    const previous: AlbumMove[] = [];
    const singles: ReleasedSingle[] = [];
    for (const r of rows) {
      const album = r.albumId
        ? await db.get<AlbumMove['album'] & object>('SELECT * FROM albums WHERE id = ?', [
            r.albumId,
          ])
        : null;
      if (album && album.single_pref === 1) {
        const n = await db.get<{ n: number }>(
          'SELECT COUNT(*) AS n FROM tracks WHERE album_id = ?',
          [album.id],
        );
        if (n?.n === 1) continue;
      }
      previous.push({ trackId: r.id, album: album ?? null, albumArtist: r.albumArtist });
      const single = await upsertAlbum(db, {
        title: r.title,
        albumArtist: usableAlbumArtist(r.artist) ? r.artist : r.albumArtist || UNKNOWN_ARTIST,
        year: r.year ?? (album?.year as number | null) ?? undefined,
        addedAt: r.addedAt,
        own: true,
      });
      await db.run('UPDATE tracks SET album_id = ? WHERE id = ?', [single.id, r.id]);
      const art = (album?.artwork_path as string | null) ?? null;
      if (art)
        await db.run('UPDATE albums SET artwork_path = ?, palette = ? WHERE id = ?', [
          art,
          album!.palette ?? null,
          single.id,
        ]);
      singles.push({ trackId: r.id, albumId: single.id, filePath: r.filePath, hasArtwork: !!art });
    }
    await cleanupOrphans(db);
    return { singles, previous };
  });
  await afterEdit(db, before);
  return out;
}

/** Moves songs into an existing album, or into a new one titled `newTitle`. */
export async function moveTracksToAlbum(
  db: Db,
  ids: number[],
  target: { albumId: number } | { newTitle: string },
): Promise<{ albumId: number; previous: AlbumMove[] }> {
  const before = new Map((await getTracksByIds(db, ids)).map((t) => [t.id, t]));
  const moved = await db.tx(async () => {
    const rows = await getTracksByIds(db, ids);
    const previous: AlbumMove[] = [];
    for (const r of rows) {
      const album = r.albumId
        ? await db.get<AlbumMove['album'] & object>('SELECT * FROM albums WHERE id = ?', [
            r.albumId,
          ])
        : null;
      previous.push({ trackId: r.id, album: album ?? null, albumArtist: r.albumArtist });
    }
    let albumId: number;
    if ('albumId' in target) albumId = target.albumId;
    else {
      const first = rows[0];
      albumId = (
        await upsertAlbum(db, {
          title: target.newTitle.trim() || UNKNOWN_ALBUM,
          albumArtist: first?.artist || UNKNOWN_ARTIST,
          year: first?.year ?? undefined,
          addedAt: Date.now(),
        })
      ).id;
    }
    for (const r of rows)
      await db.run('UPDATE tracks SET album_id = ? WHERE id = ?', [albumId, r.id]);
    await cleanupOrphans(db);
    return { albumId, previous };
  });
  await afterEdit(db, before);
  return moved;
}

/** Undoes `moveTracksToAlbum`, recreating albums that were removed because they became empty. */
export async function undoAlbumMove(db: Db, previous: AlbumMove[]): Promise<void> {
  const before = new Map(
    (
      await getTracksByIds(
        db,
        previous.map((p) => p.trackId),
      )
    ).map((t) => [t.id, t]),
  );
  await db.tx(async () => {
    for (const p of previous) {
      let albumId: number | null = null;
      if (p.album) {
        const row = p.album;
        const byId = await db.get<{ album_key: string }>(
          'SELECT album_key FROM albums WHERE id = ?',
          [row.id],
        );
        const byKey = await db.get<{ id: number }>('SELECT id FROM albums WHERE album_key = ?', [
          row.album_key,
        ]);
        if (byId?.album_key === row.album_key) albumId = row.id;
        else if (byKey) albumId = byKey.id;
        else {
          const values: Record<string, Param> = { ...row };
          if (byId) delete values.id;
          if (p.albumArtist) values.album_artist_id = await upsertArtist(db, p.albumArtist);
          const cols = Object.keys(values);
          const r = await db.run(
            `INSERT INTO albums (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
            cols.map((c) => values[c] ?? null),
          );
          albumId = byId ? r.lastInsertRowId : row.id;
        }
      }
      await db.run('UPDATE tracks SET album_id = ? WHERE id = ?', [albumId, p.trackId]);
    }
    await cleanupOrphans(db);
  });
  await afterEdit(db, before);
}

export interface AlbumPatch {
  title?: string;
  albumArtist?: string;
  year?: number | null;
  /** true = a single (or EP), false = an album, null = decide from the title and songs. */
  single?: boolean | null;
}

/** Edits an album; if the new title/artist matches another album, the two are merged. */
export async function updateAlbum(db: Db, albumId: number, patch: AlbumPatch): Promise<number> {
  const ids = (
    await db.all<{ id: number }>('SELECT id FROM tracks WHERE album_id = ?', [albumId])
  ).map((r) => r.id);
  const before = new Map((await getTracksByIds(db, ids)).map((t) => [t.id, t]));
  const target = await updateAlbumOnly(db, albumId, patch);
  // Merged into another album: it keeps one album remix (the newest), as when making one.
  if (target !== albumId) await pruneMergedRemixes(db, target);
  await fillArtistsFromAlbum(db, target);
  // An album remix is named after its album.
  const album = await getAlbum(db, target);
  if (album)
    await db.run(
      `UPDATE tracks SET title = ? WHERE title LIKE '%: Album Remix'
         AND id IN (SELECT track_id FROM remixes WHERE kind = 'album' AND album_id = ?)`,
      [`${album.title}: Album Remix`, target],
    );
  await afterEdit(db, before);
  return target;
}

export interface RemixesReplaced {
  /** Deleted remix songs (their pages and queue entries follow `by`). */
  ids: number[];
  /** Their audio files, for the caller to delete. */
  paths: string[];
  /** The remix that replaced them, if one is left. */
  by: number | null;
}
const replacedListeners = new Set<(e: RemixesReplaced) => void>();

/** Called when an edit removed remixes replaced by another one (e.g. two albums merged). */
export function onRemixesReplaced(fn: (e: RemixesReplaced) => void): () => void {
  replacedListeners.add(fn);
  return () => replacedListeners.delete(fn);
}

/** After a merge: drops replaced album remixes (never inside a transaction: deleteTracks has one). */
async function pruneMergedRemixes(db: Db, albumId: number): Promise<void> {
  const ids = await replacedRemixTracks(db);
  if (!ids.length) return;
  const by =
    (
      await db.get<{ id: number }>(
        `SELECT track_id AS id FROM remixes WHERE kind = 'album' AND album_id = ?
         ORDER BY created_at DESC, id DESC LIMIT 1`,
        [albumId],
      )
    )?.id ?? null;
  const paths = await deleteTracks(db, ids);
  for (const fn of replacedListeners) fn({ ids, paths, by });
}

/** Album artists that say nothing about who sings a song. */
const NOT_AN_ARTIST = ['unknown artist', 'various artists', 'various', 'va', 'unknown'];

/** True when an album artist can stand in for a song's missing artist. */
export const usableAlbumArtist = (name: string | null | undefined): name is string =>
  !!name?.trim() && !NOT_AN_ARTIST.includes(name.trim().toLowerCase());

/**
 * Songs credited to "Unknown Artist" on an album with a real album artist get that artist
 * (all albums, or just `albumId`). Returns how many songs changed.
 */
export async function fillArtistsFromAlbum(db: Db, albumId?: number): Promise<number> {
  const rows = await db.all<{ id: number; artistId: number; name: string }>(
    `SELECT t.id, al.album_artist_id AS artistId, aa.name FROM tracks t
     JOIN artists ar ON ar.id = t.artist_id
     JOIN albums al ON al.id = t.album_id
     JOIN artists aa ON aa.id = al.album_artist_id
     WHERE LOWER(ar.name) = LOWER(?)${albumId !== undefined ? ' AND al.id = ?' : ''}`,
    albumId !== undefined ? [UNKNOWN_ARTIST, albumId] : [UNKNOWN_ARTIST],
  );
  const fix = rows.filter((r) => usableAlbumArtist(r.name));
  if (!fix.length) return 0;
  await db.tx(async () => {
    for (const r of fix) {
      await db.run('UPDATE tracks SET artist_id = ? WHERE id = ?', [r.artistId, r.id]);
      await linkTrackArtists(db, r.id);
    }
    await cleanupOrphans(db);
  });
  return fix.length;
}

async function updateAlbumOnly(db: Db, albumId: number, patch: AlbumPatch): Promise<number> {
  return db.tx(async () => {
    const cur = await getAlbum(db, albumId);
    if (!cur) return albumId;
    const title = patch.title?.trim() || cur.title;
    const artistName = patch.albumArtist?.trim() || cur.albumArtist || UNKNOWN_ARTIST;
    // Same title and artist (e.g. only the year changed): keep the album as it is, even when
    // it's a song's own single that shares its name with another release.
    const renamed = albumKey(title, artistName) !== albumKey(cur.title, cur.albumArtist ?? '');
    const key = albumKey(title, artistName);
    const other = renamed
      ? await db.get<{ id: number; artwork_path: string | null }>(
          'SELECT id, artwork_path FROM albums WHERE album_key = ? AND id <> ?',
          [key, albumId],
        )
      : null;
    let target = albumId;
    if (other) {
      await db.run('UPDATE tracks SET album_id = ? WHERE album_id = ?', [other.id, albumId]);
      await db.run('UPDATE remixes SET album_id = ? WHERE album_id = ?', [other.id, albumId]);
      if (cur.pinnedAt)
        await db.run('UPDATE albums SET pinned_at = COALESCE(pinned_at, ?) WHERE id = ?', [
          cur.pinnedAt,
          other.id,
        ]);
      if (!other.artwork_path && cur.artwork)
        await db.run('UPDATE albums SET artwork_path = ?, palette = ? WHERE id = ?', [
          cur.artwork,
          cur.palette,
          other.id,
        ]);
      target = other.id;
    } else {
      const artistId = await upsertArtist(db, artistName);
      if (renamed)
        await db.run(
          'UPDATE albums SET title = ?, album_artist_id = ?, album_key = ? WHERE id = ?',
          [title, artistId, key, albumId],
        );
      else
        await db.run('UPDATE albums SET title = ?, album_artist_id = ? WHERE id = ?', [
          title,
          artistId,
          albumId,
        ]);
    }
    if (patch.year !== undefined) {
      await db.run('UPDATE albums SET year = ? WHERE id = ?', [patch.year, target]);
      await db.run('UPDATE tracks SET year = ? WHERE album_id = ?', [patch.year, target]);
    }
    if (patch.single !== undefined)
      await db.run('UPDATE albums SET single_pref = ? WHERE id = ?', [
        patch.single === null ? null : patch.single ? 1 : 0,
        target,
      ]);
    await cleanupOrphans(db);
    return target;
  });
}

/**
 * Songs filed under "Unknown Album" (imported before singles were supported) each become their
 * own single, named after the song, with its year. The shared album's cover goes to the song
 * only when it was the album's one song; otherwise each cover is read again from its file
 * (singlesMissingArtwork). Returns how many songs moved.
 */
export async function splitUnknownAlbums(db: Db): Promise<number> {
  const albums = await db.all<{ id: number; artwork: string | null; palette: string | null }>(
    'SELECT id, artwork_path AS artwork, palette FROM albums WHERE album_key LIKE ?',
    [`${normKey(UNKNOWN_ALBUM)}\u0001%`],
  );
  let moved = 0;
  for (const al of albums) {
    const songs = await db.all<{
      id: number;
      title: string;
      artist: string | null;
      albumArtist: string | null;
      year: number | null;
      addedAt: number;
    }>(
      `SELECT t.id, t.title, ar.name AS artist, aa.name AS albumArtist, t.year, t.added_at AS addedAt
       FROM tracks t LEFT JOIN artists ar ON ar.id = t.artist_id
       LEFT JOIN albums a ON a.id = t.album_id LEFT JOIN artists aa ON aa.id = a.album_artist_id
       WHERE t.album_id = ?`,
      [al.id],
    );
    await db.tx(async () => {
      for (const s of songs) {
        const single = await upsertAlbum(db, {
          title: s.title,
          albumArtist: usableAlbumArtist(s.artist) ? s.artist : s.albumArtist || UNKNOWN_ARTIST,
          year: s.year ?? undefined,
          addedAt: s.addedAt,
          own: true,
        });
        await db.run('UPDATE tracks SET album_id = ? WHERE id = ?', [single.id, s.id]);
        if (songs.length === 1 && al.artwork && !single.artwork)
          await db.run('UPDATE albums SET artwork_path = ?, palette = ? WHERE id = ?', [
            al.artwork,
            al.palette,
            single.id,
          ]);
        moved++;
      }
      await cleanupOrphans(db);
    });
  }
  return moved;
}

/**
 * Songs without an album that share a single only because they have the same title (imported
 * before each song got its own) each get their own single again, with their own year; their
 * covers are read again from their files (singlesMissingArtwork). Returns how many songs moved.
 */
export async function splitSharedSingles(db: Db): Promise<number> {
  const albums = await db.all<{ id: number; title: string }>(
    `SELECT al.id, al.title FROM albums al JOIN tracks t ON t.album_id = al.id
     WHERE al.single_pref = 1 GROUP BY al.id HAVING COUNT(t.id) > 1`,
  );
  let moved = 0;
  for (const al of albums) {
    const songs = await db.all<{
      id: number;
      title: string;
      tags: string;
      artist: string | null;
      albumArtist: string | null;
      year: number | null;
      addedAt: number;
    }>(
      `SELECT t.id, t.title, t.original_tags AS tags, ar.name AS artist, aa.name AS albumArtist,
         t.year, t.added_at AS addedAt
       FROM tracks t LEFT JOIN artists ar ON ar.id = t.artist_id
       LEFT JOIN albums a ON a.id = t.album_id LEFT JOIN artists aa ON aa.id = a.album_artist_id
       WHERE t.album_id = ? ORDER BY t.id`,
      [al.id],
    );
    const noAlbumSong = (s: (typeof songs)[number]) => {
      try {
        return isNoAlbum((JSON.parse(s.tags) as Partial<OriginalTags>).album);
      } catch {
        return false;
      }
    };
    // Only songs the user didn't put together: all without an album, all named like the single.
    if (!songs.every((s) => normKey(s.title) === normKey(al.title) && noAlbumSong(s))) continue;
    await db.tx(async () => {
      if (songs[0]!.year !== null)
        await db.run('UPDATE albums SET year = ? WHERE id = ?', [songs[0]!.year, al.id]);
      for (const s of songs.slice(1)) {
        const single = await upsertAlbum(db, {
          title: s.title,
          albumArtist: s.albumArtist || s.artist || UNKNOWN_ARTIST,
          year: s.year ?? undefined,
          addedAt: s.addedAt,
          own: true,
        });
        await db.run('UPDATE tracks SET album_id = ? WHERE id = ?', [single.id, s.id]);
        moved++;
      }
    });
  }
  return moved;
}

/** Singles with no cover at all (neither theirs nor their song's): covers to read from the files. */
export function singlesMissingArtwork(db: Db): Promise<{ albumId: number; filePath: string }[]> {
  return db.all(
    `SELECT al.id AS albumId, MIN(t.file_path) AS filePath FROM albums al JOIN tracks t ON t.album_id = al.id
     WHERE al.single_pref = 1 AND al.artwork_path IS NULL
     GROUP BY al.id HAVING SUM(t.artwork_path IS NOT NULL) = 0`,
  );
}

export async function resetAlbum(db: Db, albumId: number): Promise<number> {
  const row = await db.get<{ original_meta: string }>(
    'SELECT original_meta FROM albums WHERE id = ?',
    [albumId],
  );
  if (!row) return albumId;
  const o = JSON.parse(row.original_meta) as {
    title: string;
    albumArtist: string;
    year: number | null;
    artwork?: string | null;
    palette?: Palette | null;
  };
  const target = await updateAlbum(db, albumId, {
    title: o.title,
    albumArtist: o.albumArtist,
    year: o.year,
  });
  if (o.artwork !== undefined)
    await setAlbumArtwork(db, target, o.artwork ?? null, o.palette ?? null);
  const songs = await db.all<{ id: number; original_tags: string }>(
    'SELECT id, original_tags FROM tracks WHERE album_id = ?',
    [target],
  );
  for (const s of songs) {
    const tags = JSON.parse(s.original_tags) as OriginalTags;
    await db.run('UPDATE tracks SET track_no = ?, disc_no = ? WHERE id = ?', [
      tags.trackNo ?? null,
      tags.discNo ?? null,
      s.id,
    ]);
  }
  return target;
}

/** Deletes tracks and returns their file paths (caller removes files). */
export async function deleteTracks(db: Db, ids: number[]): Promise<string[]> {
  const rows = await getTracksByIds(db, ids);
  await db.tx(async () => {
    await deleteTrackRows(db, ids);
    await cleanupOrphans(db);
  });
  return rows.map((r) => r.filePath);
}

/** Deletes tracks by id, 500 at a time (no transaction of its own; files are the caller's). */
export async function deleteTrackRows(db: Db, ids: number[]): Promise<void> {
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    await db.run(`DELETE FROM tracks WHERE id IN (${chunk.map(() => '?').join(',')})`, chunk);
  }
}

/** Removes albums/artists/genres that no longer have tracks. Returns orphaned artwork paths. */
export async function cleanupOrphans(db: Db): Promise<string[]> {
  const art = await db.all<{ artwork_path: string }>(
    `SELECT artwork_path FROM albums WHERE artwork_path IS NOT NULL
       AND id NOT IN (SELECT DISTINCT album_id FROM tracks WHERE album_id IS NOT NULL)`,
  );
  await db.run(
    'DELETE FROM albums WHERE id NOT IN (SELECT DISTINCT album_id FROM tracks WHERE album_id IS NOT NULL)',
  );
  await db.run(`DELETE FROM artists WHERE id NOT IN (SELECT DISTINCT artist_id FROM tracks WHERE artist_id IS NOT NULL)
    AND id NOT IN (SELECT DISTINCT album_artist_id FROM albums WHERE album_artist_id IS NOT NULL)
    AND id NOT IN (SELECT DISTINCT artist_id FROM track_artists)`);
  await db.run('DELETE FROM genres WHERE id NOT IN (SELECT DISTINCT genre_id FROM track_genres)');
  const stillUsed = new Set(
    (
      await db.all<{ p: string }>(
        `SELECT artwork_path AS p FROM albums WHERE artwork_path IS NOT NULL
         UNION SELECT artwork_path AS p FROM tracks WHERE artwork_path IS NOT NULL`,
      )
    ).map((r) => r.p),
  );
  return art.map((a) => a.artwork_path).filter((p) => !stillUsed.has(p));
}

// ---------- Search ----------

export function ftsQuery(input: string): string | null {
  const tokens = input
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(0, 8);
  if (!tokens.length) return null;
  return tokens.map((t) => `"${t.replace(/"/g, '""')}"*`).join(' AND ');
}

export interface SearchResults {
  tracks: TrackRow[];
  albums: AlbumRow[];
  artists: ArtistRow[];
  genres: GenreRow[];
}

/** Folds text for matching: no accents, case or punctuation ("Beyoncé" → "beyonce"). */
export const foldText = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** True when the (folded) query appears in the name, accents, case and punctuation aside. */
const matchesPhrase = (name: string, phrase: string) => {
  const f = foldText(name);
  return f.includes(phrase) || f.replace(/ /g, '').includes(phrase.replace(/ /g, ''));
};

/** Ids of the names that match (then sorted and limited in SQL; ids are inlined integers). */
const matchingIds = (rows: { id: number; name: string; also?: string | null }[], phrase: string) =>
  rows
    .filter((r) => matchesPhrase(r.name, phrase) || (!!r.also && matchesPhrase(r.also, phrase)))
    .map((r) => r.id);

const inList = (ids: number[]) => (ids.length ? ids.join(',') : 'NULL');

export async function search(db: Db, input: string, limit = 30): Promise<SearchResults> {
  const q = ftsQuery(input);
  const phrase = foldText(input);
  if (!q || !phrase) return { tracks: [], albums: [], artists: [], genres: [] };
  // Albums, artists and genres are matched like songs: accents, case and punctuation aside.
  const [albumNames, artistNames, genreNames] = await Promise.all([
    db.all<{ id: number; name: string; also: string | null }>(
      `SELECT al.id, al.title AS name, aa.name AS also
       FROM albums al LEFT JOIN artists aa ON aa.id = al.album_artist_id`,
    ),
    db.all<{ id: number; name: string }>('SELECT id, name FROM artists'),
    db.all<{ id: number; name: string }>('SELECT id, name FROM genres'),
  ]);
  const [tracks, albums, artists, genres] = await Promise.all([
    db.all<TrackRow>(
      `${TRACK_SELECT} JOIN (SELECT rowid AS id, rank FROM tracks_fts WHERE tracks_fts MATCH ? ORDER BY rank LIMIT ?) f
       ON f.id = t.id ORDER BY f.rank`,
      [q, limit],
    ),
    db.all<AlbumRow>(
      `${ALBUM_SELECT} WHERE al.id IN (${inList(matchingIds(albumNames, phrase))})
       GROUP BY al.id ORDER BY al.title COLLATE NOCASE LIMIT ?`,
      [12],
    ),
    db.all<ArtistRow>(
      `${ARTIST_SELECT}
       FROM artists ar JOIN track_artists ta ON ta.artist_id = ar.id JOIN tracks t ON t.id = ta.track_id
       WHERE ar.id IN (${inList(matchingIds(artistNames, phrase))})
       GROUP BY ar.id ORDER BY ar.name COLLATE NOCASE LIMIT ?`,
      [12],
    ),
    db.all<GenreRow>(
      `SELECT g.id, g.name, COUNT(tg.track_id) AS trackCount, NULL AS artwork
       FROM genres g JOIN track_genres tg ON tg.genre_id = g.id
       WHERE g.id IN (${inList(matchingIds(genreNames, phrase))})
       GROUP BY g.id ORDER BY g.name COLLATE NOCASE LIMIT ?`,
      [8],
    ),
  ]);
  return { tracks, albums, artists, genres };
}
