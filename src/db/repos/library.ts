import type { Palette } from '../../lib/color';
import { compileRules, type SmartRules } from '../../playlists/rules';
import type { Db, Param } from '../types';
import { linkTrackArtists } from './artists';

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
    ${LONG_FORM_SQL} AS longForm, t.long_form AS longFormPref, t.resume_position AS resumePosition
  FROM tracks t
  LEFT JOIN artists ar ON ar.id = t.artist_id
  LEFT JOIN albums al ON al.id = t.album_id
  LEFT JOIN artists aa ON aa.id = al.album_artist_id`;

export const normKey = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
export const albumKey = (title: string, albumArtist: string) =>
  `${normKey(title)}\u0001${normKey(albumArtist)}`;

export const UNKNOWN_ARTIST = 'Unknown Artist';
export const UNKNOWN_ALBUM = 'Unknown Album';

/** No album: a song without an album tag (or set to "Unknown Album") is its own single. */
export const isNoAlbum = (title: string | null | undefined) =>
  !title?.trim() || normKey(title) === normKey(UNKNOWN_ALBUM);

const lowerTitle = (al: string) => `lower(trim(${al}.title))`;
/**
 * Release type of album `al`: the user's choice (single_pref), else "… - EP" / "… - Single"
 * titles, songs imported without an album, and one-song releases named after their song.
 */
export const releaseTypeSql = (al: string) => `CASE
    WHEN ${al}.single_pref = 0 THEN 'album'
    WHEN ${lowerTitle(al)} LIKE '% - ep' OR ${lowerTitle(al)} LIKE '%(ep)' OR ${lowerTitle(al)} LIKE '%[ep]' THEN 'ep'
    WHEN ${al}.single_pref = 1 OR ${lowerTitle(al)} LIKE '% - single' OR ${lowerTitle(al)} LIKE '%(single)'
      OR ${lowerTitle(al)} LIKE '%[single]' THEN 'single'
    WHEN (SELECT COUNT(*) FROM tracks x WHERE x.album_id = ${al}.id) = 1
      AND EXISTS (SELECT 1 FROM tracks x WHERE x.album_id = ${al}.id
        AND (lower(trim(x.title)) = ${lowerTitle(al)}
          OR substr(lower(trim(x.title)), 1, length(${lowerTitle(al)}) + 2) = ${lowerTitle(al)} || ' (')) THEN 'single'
    ELSE 'album' END`;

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
}

export async function upsertAlbum(
  db: Db,
  a: AlbumUpsert,
): Promise<{ id: number; artwork: string | null; created: boolean }> {
  const key = albumKey(a.title, a.albumArtist);
  const found = await db.get<{ id: number; artwork: string | null; year: number | null }>(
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
    [a.title.trim(), artistId, a.year ?? null, key, original, a.addedAt, a.single ? 1 : null],
  );
  return { id: r.lastInsertRowId, artwork: null, created: true };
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
      title, artist_id, album_id, track_no, disc_no, year, composer, added_at, original_tags)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
    ${releaseTypeSql('al')} AS releaseType, al.pinned_at AS pinnedAt
  FROM albums al
  JOIN tracks t ON t.album_id = al.id
  LEFT JOIN artists aa ON aa.id = al.album_artist_id`;

export function listAlbums(db: Db, sort: AlbumSort = 'title'): Promise<AlbumRow[]> {
  // Pinned albums first (in the same order).
  return db.all<AlbumRow>(
    `${ALBUM_SELECT} GROUP BY al.id ORDER BY al.pinned_at IS NULL, ${ALBUM_ORDER[sort]}`,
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
): Promise<TrackRow[]> {
  const c = compileRules(rules, now, seed);
  return db.all<TrackRow>(
    `${TRACK_SELECT} WHERE ${c.where} ORDER BY ${c.orderBy}${c.limit ? ` LIMIT ${c.limit}` : ''}`,
    c.params,
  );
}

export async function countRules(db: Db, rules: SmartRules, now = Date.now()): Promise<number> {
  const c = compileRules({ ...rules, sort: undefined }, now);
  const sql = `SELECT COUNT(*) AS n FROM (SELECT t.id FROM tracks t
    LEFT JOIN artists ar ON ar.id = t.artist_id LEFT JOIN albums al ON al.id = t.album_id
    LEFT JOIN artists aa ON aa.id = al.album_artist_id WHERE ${c.where}${c.limit ? ` LIMIT ${c.limit}` : ''})`;
  return (await db.get<{ n: number }>(sql, c.params))?.n ?? 0;
}

// ---------- Mutations ----------

export async function setFavorite(db: Db, ids: number[], favorite: boolean): Promise<void> {
  await db.tx(async () => {
    for (const id of ids)
      await db.run('UPDATE tracks SET favorite = ? WHERE id = ?', [favorite ? 1 : 0, id]);
  });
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

/** Applies a metadata edit to one or more tracks (bulk edit passes only the changed fields). */
export async function updateTracks(db: Db, ids: number[], patch: TrackPatch): Promise<void> {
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
      if (patch.album !== undefined || patch.albumArtist !== undefined) {
        // Album artist follows the track artist when they were the same before the edit.
        const followArtist =
          patch.artist !== undefined && (!cur.albumArtist || cur.albumArtist === cur.artist);
        // No album: the song is its own single, named after it (as on import).
        const curSingle =
          cur.albumId !== null &&
          (
            await db.get<{ s: number | null }>('SELECT single_pref AS s FROM albums WHERE id = ?', [
              cur.albumId,
            ])
          )?.s === 1;
        const noAlbum =
          patch.album !== undefined ? isNoAlbum(patch.album) : !cur.album || isNoAlbum(cur.album);
        const songTitle = patch.title?.trim() || cur.title;
        const album = await upsertAlbum(db, {
          title: noAlbum ? songTitle : patch.album?.trim() || cur.album!,
          albumArtist:
            patch.albumArtist?.trim() ||
            (followArtist ? patch.artist!.trim() : cur.albumArtist) ||
            cur.artist ||
            UNKNOWN_ARTIST,
          year: patch.year ?? cur.year ?? undefined,
          addedAt: Date.now(),
          single: noAlbum || (patch.album === undefined && curSingle),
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
      if (patch.trackNo !== undefined) set('track_no', patch.trackNo);
      if (patch.discNo !== undefined) set('disc_no', patch.discNo);
      if (patch.year !== undefined) set('year', patch.year);
      if (patch.composer !== undefined) set('composer', patch.composer?.trim() || null);
      if (sets.length)
        await db.run(`UPDATE tracks SET ${sets.join(', ')} WHERE id = ?`, [...params, id]);
      if (patch.artist !== undefined || patch.title !== undefined) await linkTrackArtists(db, id);
      if (patch.genres) await setTrackGenres(db, id, patch.genres);
    }
    await cleanupOrphans(db);
  });
  await afterEdit(db, before);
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
    const row = await db.get<{ orig: string; online: string | null }>(
      `SELECT t.original_tags AS orig, o.genres AS online FROM tracks t
       LEFT JOIN track_online o ON o.track_id = t.id WHERE t.id = ?`,
      [id],
    );
    if (!row) continue;
    let tagged: string[] = [];
    let online: string[] = [];
    try {
      tagged = ((JSON.parse(row.orig) as { genres?: string[] }).genres ?? []).map(normKey);
      online = row.online ? (JSON.parse(row.online) as string[]) : [];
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
    await updateTracks(db, [id], {
      title: o.title,
      artist: o.artist,
      album: o.album,
      albumArtist: o.albumArtist,
      trackNo: o.trackNo,
      discNo: o.discNo,
      year: o.year,
      composer: o.composer,
      genres: o.genres,
    });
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
    const key = albumKey(title, artistName);
    const other = await db.get<{ id: number; artwork_path: string | null }>(
      'SELECT id, artwork_path FROM albums WHERE album_key = ? AND id <> ?',
      [key, albumId],
    );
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
      await db.run('UPDATE albums SET title = ?, album_artist_id = ?, album_key = ? WHERE id = ?', [
        title,
        artistId,
        key,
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
          single: true,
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
    for (const id of ids) await db.run('DELETE FROM tracks WHERE id = ?', [id]);
    await cleanupOrphans(db);
  });
  return rows.map((r) => r.filePath);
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

export async function search(db: Db, input: string, limit = 30): Promise<SearchResults> {
  const q = ftsQuery(input);
  if (!q) return { tracks: [], albums: [], artists: [], genres: [] };
  const like = `%${input.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const [tracks, albums, artists, genres] = await Promise.all([
    db.all<TrackRow>(
      `${TRACK_SELECT} JOIN (SELECT rowid AS id, rank FROM tracks_fts WHERE tracks_fts MATCH ? ORDER BY rank LIMIT ?) f
       ON f.id = t.id ORDER BY f.rank`,
      [q, limit],
    ),
    db.all<AlbumRow>(
      `${ALBUM_SELECT} WHERE al.title LIKE ? ESCAPE '\\' OR aa.name LIKE ? ESCAPE '\\'
       GROUP BY al.id ORDER BY al.title COLLATE NOCASE LIMIT ?`,
      [like, like, 12],
    ),
    db.all<ArtistRow>(
      `${ARTIST_SELECT}
       FROM artists ar JOIN track_artists ta ON ta.artist_id = ar.id JOIN tracks t ON t.id = ta.track_id
       WHERE ar.name LIKE ? ESCAPE '\\' GROUP BY ar.id ORDER BY ar.name COLLATE NOCASE LIMIT ?`,
      [like, 12],
    ),
    db.all<GenreRow>(
      `SELECT g.id, g.name, COUNT(tg.track_id) AS trackCount, NULL AS artwork
       FROM genres g JOIN track_genres tg ON tg.genre_id = g.id
       WHERE g.name LIKE ? ESCAPE '\\' GROUP BY g.id ORDER BY g.name COLLATE NOCASE LIMIT ?`,
      [like, 8],
    ),
  ]);
  return { tracks, albums, artists, genres };
}
