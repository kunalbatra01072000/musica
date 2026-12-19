import { parseLyrics } from '../../lyrics/lrc';
import type { Db } from '../types';
import { normKey } from './library';

/**
 * Where lyrics came from. `user` is written by the sync editor, `online` by LRCLIB,
 * `generated` by on-device transcription.
 */
export type LyricsSource = 'embedded' | 'lrc' | 'user' | 'online' | 'generated';

export interface LyricsRow {
  source: LyricsSource;
  synced: number;
  content: string;
}

export async function setLyrics(db: Db, trackId: number, source: LyricsSource, content: string): Promise<void> {
  const parsed = parseLyrics(content);
  await db.run(
    `INSERT INTO lyrics (track_id, source, synced, content) VALUES (?, ?, ?, ?)
     ON CONFLICT(track_id, source) DO UPDATE SET synced = excluded.synced, content = excluded.content`,
    [trackId, source, parsed.synced ? 1 : 0, content],
  );
}

export async function removeLyrics(db: Db, trackId: number, source: LyricsSource): Promise<void> {
  await db.run('DELETE FROM lyrics WHERE track_id = ? AND source = ?', [trackId, source]);
}

export async function removeAllLyrics(db: Db, trackId: number): Promise<void> {
  await db.run('DELETE FROM lyrics WHERE track_id = ?', [trackId]);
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

const stem = (name: string) => normKey(name.replace(/\.[^.]+$/, ''));

/** Finds the track an .lrc file belongs to, by original filename, "Artist - Title", or title. */
export async function matchLyricsFile(db: Db, fileName: string): Promise<number | null> {
  const s = stem(fileName);
  const rows = await db.all<{ id: number; original_name: string; title: string; artist: string | null }>(
    `SELECT t.id, t.original_name, t.title, ar.name AS artist FROM tracks t LEFT JOIN artists ar ON ar.id = t.artist_id`,
  );
  const byFile = rows.find((r) => stem(r.original_name) === s);
  if (byFile) return byFile.id;
  const byArtistTitle = rows.find((r) => r.artist && normKey(`${r.artist} - ${r.title}`) === s);
  if (byArtistTitle) return byArtistTitle.id;
  const byTitle = rows.filter((r) => normKey(r.title) === s);
  return byTitle.length === 1 ? byTitle[0]!.id : null;
}
