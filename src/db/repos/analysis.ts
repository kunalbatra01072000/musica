import { decode } from '../../ml/embedding';
import type { MoodScores } from '../../ml/mood';
import type { Candidate } from '../../radio/radio';
import type { Db } from '../types';
import { mainGenres, meanStyles, suggestFromStyles } from '../../ml/genres';
import { addGenreToTracks, LONG_FORM_SECONDS, normKey, NOT_REMIX, UNKNOWN_ALBUM } from './library';

/** Bump when the model or preprocessing changes, so tracks get re-analysed. */
export const MODEL_ID = 'discogs-effnet-1';

export interface AnalysisResult {
  embedding: string | null;
  /** [labelIndex, score] for the strongest styles. */
  styles: [number, number][];
  error?: string;
  /** Mood probabilities; null when the mood model couldn't run. Omitted for failed analyses. */
  mood?: MoodScores | null;
}

export async function saveAnalysis(db: Db, trackId: number, r: AnalysisResult, now = Date.now()): Promise<void> {
  await db.run(
    `INSERT INTO track_analysis (track_id, model, analyzed_at, embedding, styles, error) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(track_id) DO UPDATE SET model = excluded.model, analyzed_at = excluded.analyzed_at,
       embedding = excluded.embedding, styles = excluded.styles, error = excluded.error`,
    [trackId, MODEL_ID, now, r.embedding, JSON.stringify(r.styles), r.error ?? null],
  );
  if (r.mood !== undefined) await saveMood(db, trackId, r.mood, now);
}

/** Device moods never replace moods found online (track_mood.source = 'online'). */
export async function saveMood(db: Db, trackId: number, m: MoodScores | null, now = Date.now()): Promise<void> {
  await db.run(
    `INSERT INTO track_mood (track_id, analyzed_at, happy, sad, relaxed, aggressive, party, dance, acoustic, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'device')
     ON CONFLICT(track_id) DO UPDATE SET analyzed_at = excluded.analyzed_at, happy = excluded.happy,
       sad = excluded.sad, relaxed = excluded.relaxed, aggressive = excluded.aggressive, party = excluded.party,
       dance = excluded.dance, acoustic = excluded.acoustic, source = 'device'
     WHERE track_mood.source <> 'online'`,
    [trackId, now, m?.happy ?? null, m?.sad ?? null, m?.relaxed ?? null, m?.aggressive ?? null,
      m?.party ?? null, m?.dance ?? null, m?.acoustic ?? null],
  );
}

/** True when the track was analysed successfully before (only its mood may be missing). */
export async function wasAnalyzed(db: Db, trackId: number): Promise<boolean> {
  const row = await db.get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM track_analysis WHERE track_id = ? AND model = ? AND error IS NULL',
    [trackId, MODEL_ID],
  );
  return !!row?.n;
}

/**
 * Music tracks not yet analysed with the current model (spoken word is skipped), plus ones
 * analysed before moods existed. Tracks that failed before `retryFailedBefore` are included again.
 */
export async function unanalyzedIds(db: Db, limit = 100_000, retryFailedBefore = 0): Promise<number[]> {
  const rows = await db.all<{ id: number }>(
    `SELECT t.id FROM tracks t
     WHERE t.id NOT IN (SELECT track_id FROM track_analysis WHERE model = ?
         AND ((error IS NULL AND track_id IN (SELECT track_id FROM track_mood)) OR (error IS NOT NULL AND analyzed_at >= ?)))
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
         JOIN track_mood m ON m.track_id = a.track_id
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
  // The whole library (radio, autoplay) never includes remixes; an explicit list keeps them.
  const where = ids?.length
    ? `WHERE t.id IN (${ids.map(() => '?').join(',')})`
    : `WHERE ${NOT_REMIX}`;
  const rows = await db.all<{
    id: number;
    artistId: number | null;
    artistIds: string | null;
    albumId: number | null;
    year: number | null;
    genres: string | null;
    embedding: string | null;
  }>(
    `SELECT t.id, t.artist_id AS artistId, t.album_id AS albumId, t.year,
       (SELECT group_concat(ta.artist_id) FROM track_artists ta WHERE ta.track_id = t.id) AS artistIds,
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
    artistIds: r.artistIds ? r.artistIds.split(',').map(Number) : r.artistId !== null ? [r.artistId] : [],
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

/** Albums with this many analysed songs steer each song's genre towards the album's. */
const ALBUM_MIN = 3;

/** A track's top styles blended 50/50 with its album's average (when the album is big enough). */
async function stylesWithAlbum(
  db: Db,
  t: { styles: string; albumId: number | null; album: string | null },
  cache: Map<number, [number, number][] | null>,
): Promise<[number, number][]> {
  const own = JSON.parse(t.styles) as [number, number][];
  if (t.albumId === null || !t.album || t.album === UNKNOWN_ALBUM) return own;
  if (!cache.has(t.albumId)) {
    const rows = await db.all<{ styles: string }>(
      `SELECT a.styles FROM track_analysis a JOIN tracks t ON t.id = a.track_id
       WHERE t.album_id = ? AND a.model = ? AND a.error IS NULL`,
      [t.albumId, MODEL_ID],
    );
    cache.set(
      t.albumId,
      rows.length >= ALBUM_MIN ? meanStyles(rows.map((r) => JSON.parse(r.styles) as [number, number][])) : null,
    );
  }
  const album = cache.get(t.albumId);
  return album ? meanStyles([own, album]) : own;
}

/**
 * Gives songs that have no genre at all their main genre (e.g. "Electronic"; finer styles stay as
 * suggestions), judged from the song blended with its album so an album gets consistent genres.
 * Songs you've tagged yourself are untouched, and a genre you dismissed isn't added.
 * `trackIds` limits it to those songs. With `afterOnline`, songs still waiting for their online
 * lookup are skipped (genres found online come first). Returns how many songs got a genre.
 */
export async function autoApplyGenres(db: Db, trackIds?: number[], afterOnline = false): Promise<number> {
  const filter =
    (trackIds?.length ? `AND t.id IN (${trackIds.map(() => '?').join(',')})` : '') +
    (afterOnline ? ' AND t.id IN (SELECT track_id FROM track_online)' : '');
  const rows = await db.all<{ id: number; styles: string; albumId: number | null; album: string | null }>(
    `SELECT t.id, a.styles, t.album_id AS albumId, al.title AS album
     FROM tracks t JOIN track_analysis a ON a.track_id = t.id AND a.model = ? AND a.error IS NULL
     LEFT JOIN albums al ON al.id = t.album_id
     WHERE NOT EXISTS (SELECT 1 FROM track_genres tg WHERE tg.track_id = t.id) AND t.genres_user = 0 ${filter}`,
    [MODEL_ID, ...(trackIds ?? [])],
  );
  const cache = new Map<number, [number, number][] | null>();
  let added = 0;
  for (const r of rows) {
    const styles = await stylesWithAlbum(db, r, cache);
    const main = mainGenres(styles)[0];
    if (!main) continue;
    const dismissed = await db.get<{ x: number }>(
      "SELECT 1 AS x FROM genre_suggestions WHERE track_id = ? AND name = ? AND status = 'dismissed'",
      [r.id, main.name],
    );
    if (dismissed) continue;
    await addSuggestions(db, r.id, suggestFromStyles(styles));
    await acceptSuggestion(db, [r.id], main.name);
    added++;
  }
  return added;
}

/**
 * Starts genre detection over with the current rules: removes genres that detection added
 * (genres from the files' own tags stay), refreshes suggestions, then tags songs again.
 * Genres you dismissed stay dismissed. Returns how many songs got a genre.
 */
export async function redetectGenres(db: Db): Promise<number> {
  await clearDetectedGenres(db);
  const added = await autoApplyGenres(db);
  await refreshSuggestions(db);
  return added;
}

/**
 * Removes genres that musica added (detection, and genres found online), keeping genres from the
 * files' own tags and ones you typed. Suggestions are cleared except dismissals. Songs whose
 * genres you set yourself (tracks.genres_user) are left as they are.
 */
export async function clearDetectedGenres(db: Db): Promise<void> {
  const rows = await db.all<{ id: number; orig: string; online: string | null }>(
    `SELECT t.id, t.original_tags AS orig, o.genres AS online FROM tracks t
     LEFT JOIN track_online o ON o.track_id = t.id
     WHERE t.genres_user = 0 AND (t.id IN (SELECT track_id FROM track_analysis WHERE model = ? AND error IS NULL)
        OR o.genres IS NOT NULL)`,
    [MODEL_ID],
  );
  await db.tx(async () => {
    for (const r of rows) {
      let tagged: string[] = [];
      try {
        tagged = ((JSON.parse(r.orig) as { genres?: string[] }).genres ?? []).map(normKey);
      } catch {
        // keep nothing from malformed tags
      }
      const accepted = await db.all<{ name: string }>(
        "SELECT name FROM genre_suggestions WHERE track_id = ? AND status = 'accepted'",
        [r.id],
      );
      let online: string[] = [];
      try {
        online = r.online ? (JSON.parse(r.online) as string[]) : [];
      } catch {
        // nothing found online
      }
      for (const name of [...accepted.map((a) => a.name), ...online]) {
        if (tagged.includes(normKey(name))) continue;
        await db.run(
          'DELETE FROM track_genres WHERE track_id = ? AND genre_id IN (SELECT id FROM genres WHERE name_key = ?)',
          [r.id, normKey(name)],
        );
      }
      await db.run("DELETE FROM genre_suggestions WHERE track_id = ? AND status <> 'dismissed'", [r.id]);
    }
    await db.run('DELETE FROM genres WHERE id NOT IN (SELECT DISTINCT genre_id FROM track_genres)');
  });
}

/** Fresh suggestions for analysed songs that have none (songs keeping their own genres too). */
export async function refreshSuggestions(db: Db): Promise<void> {
  const cache = new Map<number, [number, number][] | null>();
  const rest = await db.all<{ id: number; styles: string; albumId: number | null; album: string | null }>(
    `SELECT t.id, a.styles, t.album_id AS albumId, al.title AS album
     FROM tracks t JOIN track_analysis a ON a.track_id = t.id AND a.model = ? AND a.error IS NULL
     LEFT JOIN albums al ON al.id = t.album_id
     WHERE NOT EXISTS (SELECT 1 FROM genre_suggestions s WHERE s.track_id = t.id AND s.status <> 'dismissed')`,
    [MODEL_ID],
  );
  for (const r of rest) await addSuggestions(db, r.id, suggestFromStyles(await stylesWithAlbum(db, r, cache)));
}

async function setStatus(db: Db, trackIds: number[], name: string, status: 'accepted' | 'dismissed') {
  await db.tx(async () => {
    for (const id of trackIds)
      await db.run('UPDATE genre_suggestions SET status = ? WHERE track_id = ? AND name = ?', [status, id, name]);
  });
}
