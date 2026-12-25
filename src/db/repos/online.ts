import type { MoodScores } from '../../ml/mood';
import type { Db } from '../types';
import { LONG_FORM_SECONDS, upsertGenre } from './library';

export interface OnlineFacts {
  status: 'found' | 'none' | 'error';
  reccoId?: string | null;
  isrc?: string | null;
  popularity?: number | null;
  features?: {
    energy: number;
    danceability: number;
    valence: number;
    acousticness: number;
    instrumentalness: number;
    speechiness: number;
    liveness: number;
    loudness: number;
    tempo: number;
    key: number;
    mode: number;
  } | null;
  genres?: string[];
  genreSource?: 'musicbrainz' | 'itunes' | null;
}

/** A song still waiting for its online lookup. */
export interface EnrichCandidate {
  id: number;
  title: string;
  artist: string | null;
  album: string | null;
  albumArtist: string | null;
  duration: number;
  albumId: number | null;
  /** Year of the song or its album. */
  year: number | null;
  hasGenre: number;
}

/**
 * Music to look up: songs never looked up, ones whose lookup failed before `retryErrorsBefore` and
 * ones nothing was found for before `retryNoneBefore` (services keep adding music).
 * Remixes and spoken word are skipped. Newest first.
 */
export function pendingLookups(
  db: Db,
  retryErrorsBefore = 0,
  retryNoneBefore = 0,
  limit = 50,
): Promise<EnrichCandidate[]> {
  return db.all<EnrichCandidate>(
    `SELECT t.id, t.title, ar.name AS artist, al.title AS album, aa.name AS albumArtist, t.duration,
       t.album_id AS albumId, COALESCE(t.year, al.year) AS year,
       (t.genres_user = 1 OR EXISTS (SELECT 1 FROM track_genres tg WHERE tg.track_id = t.id)) AS hasGenre
     FROM tracks t
     LEFT JOIN artists ar ON ar.id = t.artist_id
     LEFT JOIN albums al ON al.id = t.album_id
     LEFT JOIN artists aa ON aa.id = al.album_artist_id
     WHERE t.id NOT IN (SELECT track_id FROM remixes)
       AND COALESCE(t.long_form, CASE WHEN t.duration >= ? THEN 1 ELSE 0 END) = 0
       AND NOT EXISTS (SELECT 1 FROM track_online o WHERE o.track_id = t.id
         AND (o.status = 'found' OR (o.status = 'error' AND o.looked_up_at >= ?)
           OR (o.status = 'none' AND o.looked_up_at >= ?)))
     ORDER BY t.added_at DESC LIMIT ?`,
    [LONG_FORM_SECONDS, retryErrorsBefore, retryNoneBefore, limit],
  );
}

/** Songs looked up (found or not) and all songs that can be, for Settings. */
export async function lookupProgress(db: Db): Promise<{ found: number; done: number; total: number }> {
  const row = await db.get<{ found: number; done: number; total: number }>(
    `SELECT
       (SELECT COUNT(*) FROM track_online WHERE status = 'found') AS found,
       (SELECT COUNT(*) FROM track_online WHERE status <> 'error') AS done,
       (SELECT COUNT(*) FROM tracks t WHERE t.id NOT IN (SELECT track_id FROM remixes)
         AND COALESCE(t.long_form, CASE WHEN t.duration >= ? THEN 1 ELSE 0 END) = 0) AS total`,
    [LONG_FORM_SECONDS],
  );
  return { found: row?.found ?? 0, done: row?.done ?? 0, total: row?.total ?? 0 };
}

export async function saveLookup(db: Db, trackId: number, f: OnlineFacts, now = Date.now()): Promise<void> {
  const x = f.features;
  await db.run(
    `INSERT OR REPLACE INTO track_online (track_id, looked_up_at, status, recco_id, isrc, popularity, energy,
       danceability, valence, acousticness, instrumentalness, speechiness, liveness, loudness, tempo,
       musical_key, mode, genres, genre_source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      trackId,
      now,
      f.status,
      f.reccoId ?? null,
      f.isrc ?? null,
      f.popularity ?? null,
      x?.energy ?? null,
      x?.danceability ?? null,
      x?.valence ?? null,
      x?.acousticness ?? null,
      x?.instrumentalness ?? null,
      x?.speechiness ?? null,
      x?.liveness ?? null,
      x?.loudness ?? null,
      x?.tempo ?? null,
      x?.key ?? null,
      x?.mode ?? null,
      f.genres?.length ? JSON.stringify(f.genres) : null,
      f.genreSource ?? null,
    ],
  );
}

/** Mood from online audio features: replaces an on-device mood (online is the better judge). */
export async function saveOnlineMood(db: Db, trackId: number, m: MoodScores, now = Date.now()): Promise<void> {
  await db.run(
    `INSERT OR REPLACE INTO track_mood (track_id, analyzed_at, happy, sad, relaxed, aggressive, party, dance, acoustic, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'online')`,
    [trackId, now, m.happy, m.sad, m.relaxed, m.aggressive, m.party, m.dance, m.acoustic],
  );
}

/**
 * Adds genres to songs that have none (tags and your own genres are never touched). A genre you
 * dismissed for a song isn't added. Returns whether the song got any. Safe inside db.tx (the
 * lookup saves everything in one transaction, and transactions can't nest).
 */
export async function addGenresIfMissing(db: Db, trackId: number, names: string[]): Promise<boolean> {
  if (!names.length) return false;
  const has = await db.get<{ x: number }>(
    'SELECT 1 AS x FROM tracks WHERE id = ? AND (genres_user = 1 OR EXISTS (SELECT 1 FROM track_genres WHERE track_id = ?))',
    [trackId, trackId],
  );
  if (has) return false;
  let added = false;
  for (const name of names) {
    const dismissed = await db.get<{ x: number }>(
      "SELECT 1 AS x FROM genre_suggestions WHERE track_id = ? AND lower(name) = lower(?) AND status = 'dismissed'",
      [trackId, name],
    );
    if (dismissed) continue;
    const gid = await upsertGenre(db, name);
    await db.run('INSERT OR IGNORE INTO track_genres (track_id, genre_id) VALUES (?, ?)', [trackId, gid]);
    added = true;
  }
  return added;
}

/** Songs nothing was found for are looked up again on the next pass. Returns how many. */
export async function forgetNotFound(db: Db): Promise<number> {
  return (await db.run("DELETE FROM track_online WHERE status = 'none'")).changes;
}

/** Every song is looked up again on the next pass (their online moods stay until replaced). */
export async function forgetLookups(db: Db): Promise<number> {
  return (await db.run('DELETE FROM track_online')).changes;
}
