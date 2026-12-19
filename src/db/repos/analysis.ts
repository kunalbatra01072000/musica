import { decode } from '../../ml/embedding';
import type { Candidate } from '../../radio/radio';
import type { Db } from '../types';
import { addGenreToTracks, LONG_FORM_SECONDS } from './library';

/** Bump when the model or preprocessing changes, so tracks get re-analysed. */
export const MODEL_ID = 'discogs-effnet-1';

export interface AnalysisResult {
  embedding: string | null;
  /** [labelIndex, score] for the strongest styles. */
  styles: [number, number][];
  error?: string;
}

export async function saveAnalysis(db: Db, trackId: number, r: AnalysisResult, now = Date.now()): Promise<void> {
  await db.run(
    `INSERT INTO track_analysis (track_id, model, analyzed_at, embedding, styles, error) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(track_id) DO UPDATE SET model = excluded.model, analyzed_at = excluded.analyzed_at,
       embedding = excluded.embedding, styles = excluded.styles, error = excluded.error`,
    [trackId, MODEL_ID, now, r.embedding, JSON.stringify(r.styles), r.error ?? null],
  );
}

/**
 * Music tracks not yet analysed with the current model (spoken word is skipped). Tracks that
 * failed before `retryFailedBefore` are included again.
 */
export async function unanalyzedIds(db: Db, limit = 100_000, retryFailedBefore = 0): Promise<number[]> {
  const rows = await db.all<{ id: number }>(
    `SELECT t.id FROM tracks t
     WHERE t.id NOT IN (SELECT track_id FROM track_analysis WHERE model = ?
         AND (error IS NULL OR analyzed_at >= ?))
       AND COALESCE(t.long_form, CASE WHEN t.duration >= ? THEN 1 ELSE 0 END) = 0
     ORDER BY t.added_at DESC LIMIT ?`,
    [MODEL_ID, retryFailedBefore, LONG_FORM_SECONDS, limit],
  );
  return rows.map((r) => r.id);
}

/** `done` counts successful analyses only; `failed` are tracks that couldn't be read. */
export async function analysisProgress(db: Db): Promise<{ done: number; failed: number; total: number }> {
  const row = await db.get<{ done: number; failed: number; total: number }>(
    `SELECT
       (SELECT COUNT(*) FROM track_analysis a JOIN tracks t ON t.id = a.track_id
         WHERE a.model = ? AND a.error IS NULL) AS done,
       (SELECT COUNT(*) FROM track_analysis a JOIN tracks t ON t.id = a.track_id
         WHERE a.model = ? AND a.error IS NOT NULL) AS failed,
       (SELECT COUNT(*) FROM tracks WHERE COALESCE(long_form, CASE WHEN duration >= ? THEN 1 ELSE 0 END) = 0) AS total`,
    [MODEL_ID, MODEL_ID, LONG_FORM_SECONDS],
  );
  return { done: row?.done ?? 0, failed: row?.failed ?? 0, total: row?.total ?? 0 };
}

/** Every track with its tags and (if analysed) embedding, for radio and smart shuffle. */
export async function loadCandidates(db: Db, ids?: number[]): Promise<Candidate[]> {
  const where = ids?.length ? `WHERE t.id IN (${ids.map(() => '?').join(',')})` : '';
  const rows = await db.all<{
    id: number;
    artistId: number | null;
    albumId: number | null;
    year: number | null;
    genres: string | null;
    embedding: string | null;
  }>(
    `SELECT t.id, t.artist_id AS artistId, t.album_id AS albumId, t.year,
       (SELECT group_concat(g.name_key, '\u0001') FROM track_genres tg JOIN genres g ON g.id = tg.genre_id
         WHERE tg.track_id = t.id) AS genres,
       a.embedding
     FROM tracks t LEFT JOIN track_analysis a ON a.track_id = t.id AND a.model = '${MODEL_ID}'
     ${where}`,
    ids ?? [],
  );
  return rows.map((r) => ({
    id: r.id,
    artistId: r.artistId,
    albumId: r.albumId,
    year: r.year,
    genres: r.genres ? r.genres.split('\u0001') : [],
    vec: r.embedding ? decode(r.embedding) : null,
  }));
}

// ---------- Genre suggestions ----------

/** Adds pending suggestions; ones you already accepted or dismissed keep their status. */
export async function addSuggestions(db: Db, trackId: number, list: { name: string; score: number }[]): Promise<void> {
  for (const s of list)
    await db.run(
      `INSERT INTO genre_suggestions (track_id, name, score) VALUES (?, ?, ?)
       ON CONFLICT(track_id, name) DO UPDATE SET score = excluded.score`,
      [trackId, s.name, s.score],
    );
}

export interface SuggestionGroup {
  albumId: number | null;
  album: string;
  artist: string | null;
  artwork: string | null;
  trackIds: number[];
  /** Suggested genres for the album, strongest first. */
  names: { name: string; score: number; tracks: number; ids: number[] }[];
}

/**
 * Pending suggestions grouped by album. A genre is skipped for tracks that already have it.
 * `trackId` limits the result to one track.
 */
export async function pendingSuggestions(db: Db, trackId?: number): Promise<SuggestionGroup[]> {
  const rows = await db.all<{
    trackId: number;
    name: string;
    score: number;
    albumId: number | null;
    album: string | null;
    artist: string | null;
    artwork: string | null;
  }>(
    `SELECT s.track_id AS trackId, s.name, s.score, t.album_id AS albumId, al.title AS album,
       aa.name AS artist, al.artwork_path AS artwork
     FROM genre_suggestions s JOIN tracks t ON t.id = s.track_id
     LEFT JOIN albums al ON al.id = t.album_id LEFT JOIN artists aa ON aa.id = al.album_artist_id
     WHERE s.status = 'pending' ${trackId ? 'AND s.track_id = ?' : ''}
       AND NOT EXISTS (SELECT 1 FROM track_genres tg JOIN genres g ON g.id = tg.genre_id
         WHERE tg.track_id = s.track_id AND g.name_key = lower(s.name))
     ORDER BY al.title COLLATE NOCASE, s.score DESC`,
    trackId ? [trackId] : [],
  );
  const groups = new Map<string, SuggestionGroup & { byName: Map<string, { sum: number; tracks: Set<number> }> }>();
  for (const r of rows) {
    const key = String(r.albumId ?? `t${r.trackId}`);
    let g = groups.get(key);
    if (!g) {
      g = {
        albumId: r.albumId,
        album: r.album ?? 'Unknown Album',
        artist: r.artist,
        artwork: r.artwork,
        trackIds: [],
        names: [],
        byName: new Map(),
      };
      groups.set(key, g);
    }
    if (!g.trackIds.includes(r.trackId)) g.trackIds.push(r.trackId);
    const n = g.byName.get(r.name) ?? { sum: 0, tracks: new Set<number>() };
    n.sum += r.score;
    n.tracks.add(r.trackId);
    g.byName.set(r.name, n);
  }
  return [...groups.values()].map(({ byName, ...g }) => ({
    ...g,
    names: [...byName.entries()]
      .map(([name, n]) => ({ name, score: n.sum / n.tracks.size, tracks: n.tracks.size, ids: [...n.tracks] }))
      .sort((a, b) => b.tracks - a.tracks || b.score - a.score)
      .slice(0, 5),
  }));
}

export async function countPendingSuggestions(db: Db): Promise<number> {
  const row = await db.get<{ n: number }>(
    `SELECT COUNT(DISTINCT s.track_id) AS n FROM genre_suggestions s
     WHERE s.status = 'pending' AND NOT EXISTS (SELECT 1 FROM track_genres tg JOIN genres g ON g.id = tg.genre_id
       WHERE tg.track_id = s.track_id AND g.name_key = lower(s.name))`,
  );
  return row?.n ?? 0;
}

/** Adds the genre to the tracks (DB only) and marks the suggestion accepted. */
export async function acceptSuggestion(db: Db, trackIds: number[], name: string): Promise<void> {
  await addGenreToTracks(db, trackIds, name);
  await setStatus(db, trackIds, name, 'accepted');
}

export const dismissSuggestion = (db: Db, trackIds: number[], name: string) =>
  setStatus(db, trackIds, name, 'dismissed');

/**
 * Gives songs that have no genre at all their strongest suggested genre (the main genre, e.g.
 * "Electronic"; finer styles stay as suggestions). Songs you've tagged yourself are untouched.
 * `trackIds` limits it to those songs. Returns how many songs got a genre.
 */
export async function autoApplyGenres(db: Db, trackIds?: number[]): Promise<number> {
  const filter = trackIds?.length ? `AND s.track_id IN (${trackIds.map(() => '?').join(',')})` : '';
  // Suggestions are stored main genres first, so rowid breaks score ties in their favour.
  const rows = await db.all<{ trackId: number; name: string }>(
    `SELECT s.track_id AS trackId, s.name FROM genre_suggestions s
     WHERE s.status = 'pending' ${filter}
       AND NOT EXISTS (SELECT 1 FROM track_genres tg WHERE tg.track_id = s.track_id)
       AND s.rowid = (SELECT s2.rowid FROM genre_suggestions s2
         WHERE s2.track_id = s.track_id AND s2.status = 'pending'
         ORDER BY s2.score DESC, s2.rowid ASC LIMIT 1)`,
    trackIds ?? [],
  );
  const byName = new Map<string, number[]>();
  for (const r of rows) byName.set(r.name, [...(byName.get(r.name) ?? []), r.trackId]);
  for (const [name, ids] of byName) await acceptSuggestion(db, ids, name);
  return rows.length;
}

async function setStatus(db: Db, trackIds: number[], name: string, status: 'accepted' | 'dismissed') {
  await db.tx(async () => {
    for (const id of trackIds)
      await db.run('UPDATE genre_suggestions SET status = ? WHERE track_id = ? AND name = ?', [status, id, name]);
  });
}
