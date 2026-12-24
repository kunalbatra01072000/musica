import { parseLyrics } from '../../lyrics/lrc';
import type { Db } from '../types';
import { normKey } from './library';

/**
 * Where lyrics came from. `user` is written by the sync editor, `online` by older versions (LRCLIB),
 * `generated` by on-device transcription.
 */
export type LyricsSource = 'embedded' | 'lrc' | 'user' | 'online' | 'generated';

export interface LyricsRow {
  source: LyricsSource;
  synced: number;
  content: string;
}

// ---------- Change notifications ----------

type LyricsListener = (trackIds: number[]) => void;
const listeners = new Set<LyricsListener>();
const changed = new Set<number>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Called (batched, shortly after) with the songs whose lyrics were added, edited or removed, e.g.
 * so remixes made from them follow. Returns an unsubscribe function.
 */
export function onLyricsChanged(fn: LyricsListener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function noteChange(trackId: number) {
  if (!listeners.size) return;
  changed.add(trackId);
  // Outside the caller's transaction, and once for a batch (an .lrc folder import).
  flushTimer ??= setTimeout(() => {
    flushTimer = null;
    const ids = [...changed];
    changed.clear();
    for (const fn of listeners) fn(ids);
  }, 400);
}

export async function setLyrics(
  db: Db,
  trackId: number,
  source: LyricsSource,
  content: string,
): Promise<void> {
  const parsed = parseLyrics(content);
  await db.run(
    `INSERT INTO lyrics (track_id, source, synced, content) VALUES (?, ?, ?, ?)
     ON CONFLICT(track_id, source) DO UPDATE SET synced = excluded.synced, content = excluded.content`,
    [trackId, source, parsed.synced ? 1 : 0, content],
  );
  noteChange(trackId);
}

export async function removeLyrics(db: Db, trackId: number, source: LyricsSource): Promise<void> {
  await db.run('DELETE FROM lyrics WHERE track_id = ? AND source = ?', [trackId, source]);
  noteChange(trackId);
}

export async function removeAllLyrics(db: Db, trackId: number): Promise<void> {
  await db.run('DELETE FROM lyrics WHERE track_id = ?', [trackId]);
  noteChange(trackId);
}

/** Your own edits win; then synced over plain; then imported .lrc, online, embedded, generated. */
export function getLyrics(db: Db, trackId: number): Promise<LyricsRow | null> {
  return db.get<LyricsRow>(
    `SELECT source, synced, content FROM lyrics WHERE track_id = ?
     ORDER BY source = 'user' DESC, synced DESC,
       CASE source WHEN 'lrc' THEN 0 WHEN 'online' THEN 1 WHEN 'embedded' THEN 2 ELSE 3 END
     LIMIT 1`,
    [trackId],
  );
}

/** Track ids that have no lyrics at all. */
export async function tracksWithoutLyrics(db: Db): Promise<number[]> {
  const rows = await db.all<{ id: number }>(
    'SELECT id FROM tracks WHERE id NOT IN (SELECT DISTINCT track_id FROM lyrics) ORDER BY id',
  );
  return rows.map((r) => r.id);
}

// ---------- Background lyrics generation ----------

// Remixes get their lyrics from their songs' lyrics, not by listening.
const AUTO_WHERE = `t.id NOT IN (SELECT DISTINCT track_id FROM lyrics)
  AND t.id NOT IN (SELECT track_id FROM remixes)
  AND COALESCE(t.long_form, CASE WHEN t.duration >= ? THEN 1 ELSE 0 END) = 0`;

/**
 * The next song the background generator should transcribe: music without lyrics that it hasn't
 * tried yet (failures are retried when `retryErrorsBefore` is later than the failed attempt).
 * `preferId` (the song playing now) goes first; then most played and newest.
 */
export async function nextLyricsCandidate(
  db: Db,
  longFormSeconds: number,
  retryErrorsBefore = 0,
  preferId = -1,
): Promise<number | null> {
  const row = await db.get<{ id: number }>(
    `SELECT t.id FROM tracks t
     WHERE ${AUTO_WHERE}
       AND NOT EXISTS (SELECT 1 FROM lyrics_attempts la WHERE la.track_id = t.id
         AND (la.result <> 'error' OR la.tried_at >= ?))
     ORDER BY t.id = ? DESC, t.play_count DESC, t.added_at DESC LIMIT 1`,
    [longFormSeconds, retryErrorsBefore, preferId],
  );
  return row?.id ?? null;
}

/** True when background lyrics will still try this song (no lyrics, not tried yet). */
export async function awaitingAutoLyrics(
  db: Db,
  trackId: number,
  longFormSeconds: number,
  withModel = true,
  now = Date.now(),
): Promise<boolean> {
  const row = await db.get<{ n: number }>(
    withModel
      ? `SELECT COUNT(*) AS n FROM tracks t WHERE t.id = ? AND ${AUTO_WHERE}
       AND NOT EXISTS (SELECT 1 FROM lyrics_attempts la WHERE la.track_id = t.id AND la.result <> 'error')`
      : `SELECT COUNT(*) AS n FROM tracks t WHERE t.id = ? AND ${AUTO_WHERE}
       AND NOT EXISTS (SELECT 1 FROM lyrics_online lo WHERE lo.track_id = t.id AND ${ONLINE_FRESH})`,
    withModel ? [trackId, longFormSeconds] : [trackId, longFormSeconds, ...onlineFreshArgs(now)],
  );
  return !!row?.n;
}

export async function recordLyricsAttempt(
  db: Db,
  trackId: number,
  result: 'found' | 'none' | 'error',
  at = Date.now(),
): Promise<void> {
  await db.run(
    `INSERT INTO lyrics_attempts (track_id, tried_at, result) VALUES (?, ?, ?)
     ON CONFLICT(track_id) DO UPDATE SET tried_at = excluded.tried_at, result = excluded.result`,
    [trackId, at, result],
  );
}

/** Progress for Settings: songs given lyrics, songs with no words heard, and what's left. */
export async function lyricsProgress(
  db: Db,
  longFormSeconds: number,
  /** Without the speech model, songs looked up online count as done. */
  withModel = true,
  now = Date.now(),
): Promise<{ found: number; none: number; left: number }> {
  const pending = withModel
    ? `NOT EXISTS (SELECT 1 FROM lyrics_attempts la WHERE la.track_id = t.id AND la.result <> 'error')`
    : `NOT EXISTS (SELECT 1 FROM lyrics_online lo WHERE lo.track_id = t.id AND ${ONLINE_FRESH})`;
  const row = await db.get<{ found: number; none: number; left: number }>(
    `SELECT
       (SELECT COUNT(*) FROM lyrics_attempts WHERE result = 'found')
         + (SELECT COUNT(*) FROM lyrics_online WHERE result = 'found') AS found,
       (SELECT COUNT(*) FROM lyrics_attempts WHERE result = 'none') AS none,
       (SELECT COUNT(*) FROM tracks t WHERE ${AUTO_WHERE} AND ${pending}) AS left`,
    withModel ? [longFormSeconds] : [longFormSeconds, ...onlineFreshArgs(now)],
  );
  return { found: row?.found ?? 0, none: row?.none ?? 0, left: row?.left ?? 0 };
}

// ---------- Lyrics looked up online ----------

const DAY = 86_400_000;
/** An online attempt still counts: a hit, a miss in the last 30 days or an error today. */
const ONLINE_FRESH = `(lo.result = 'found' OR (lo.result = 'none' AND lo.tried_at >= ?)
  OR (lo.result = 'error' AND lo.tried_at >= ?))`;
const onlineFreshArgs = (now: number) => [now - 30 * DAY, now - DAY];

/** The next song without lyrics to look up online (the song playing now first). */
export async function nextOnlineLyricsCandidate(
  db: Db,
  longFormSeconds: number,
  preferId = -1,
  now = Date.now(),
): Promise<number | null> {
  const row = await db.get<{ id: number }>(
    `SELECT t.id FROM tracks t
     WHERE ${AUTO_WHERE}
       AND NOT EXISTS (SELECT 1 FROM lyrics_online lo WHERE lo.track_id = t.id AND ${ONLINE_FRESH})
     ORDER BY t.id = ? DESC, t.play_count DESC, t.added_at DESC LIMIT 1`,
    [longFormSeconds, ...onlineFreshArgs(now), preferId],
  );
  return row?.id ?? null;
}

export async function recordOnlineLyrics(
  db: Db,
  trackId: number,
  result: 'found' | 'none' | 'error',
  at = Date.now(),
): Promise<void> {
  await db.run(
    `INSERT INTO lyrics_online (track_id, tried_at, result) VALUES (?, ?, ?)
     ON CONFLICT(track_id) DO UPDATE SET tried_at = excluded.tried_at, result = excluded.result`,
    [trackId, at, result],
  );
}

const stem = (name: string) => normKey(name.replace(/\.[^.]+$/, ''));

/** Finds the track an .lrc file belongs to, by original filename, "Artist - Title", or title. */
export async function matchLyricsFile(db: Db, fileName: string): Promise<number | null> {
  const s = stem(fileName);
  const rows = await db.all<{
    id: number;
    original_name: string;
    title: string;
    artist: string | null;
  }>(
    `SELECT t.id, t.original_name, t.title, ar.name AS artist FROM tracks t LEFT JOIN artists ar ON ar.id = t.artist_id`,
  );
  const byFile = rows.find((r) => stem(r.original_name) === s);
  if (byFile) return byFile.id;
  const byArtistTitle = rows.find((r) => r.artist && normKey(`${r.artist} - ${r.title}`) === s);
  if (byArtistTitle) return byArtistTitle.id;
  const byTitle = rows.filter((r) => normKey(r.title) === s);
  return byTitle.length === 1 ? byTitle[0]!.id : null;
}
