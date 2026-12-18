import { parseLyrics } from '../../lyrics/lrc';
import type { Db } from '../types';
import { normKey } from './library';

export interface LyricsRow {
  source: 'embedded' | 'lrc';
  synced: number;
  content: string;
}

export async function setLyrics(db: Db, trackId: number, source: 'embedded' | 'lrc', content: string): Promise<void> {
  const parsed = parseLyrics(content);
  await db.run(
    `INSERT INTO lyrics (track_id, source, synced, content) VALUES (?, ?, ?, ?)
     ON CONFLICT(track_id, source) DO UPDATE SET synced = excluded.synced, content = excluded.content`,
    [trackId, source, parsed.synced ? 1 : 0, content],
  );
}

export async function removeLyrics(db: Db, trackId: number, source: 'embedded' | 'lrc'): Promise<void> {
  await db.run('DELETE FROM lyrics WHERE track_id = ? AND source = ?', [trackId, source]);
}

/** Imported .lrc wins over embedded lyrics; synced wins over unsynced. */
export function getLyrics(db: Db, trackId: number): Promise<LyricsRow | null> {
  return db.get<LyricsRow>(
    `SELECT source, synced, content FROM lyrics WHERE track_id = ?
     ORDER BY synced DESC, CASE source WHEN 'lrc' THEN 0 ELSE 1 END LIMIT 1`,
    [trackId],
  );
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
