import type { Db } from '../db/types';
import { type EditLine, toLrc } from './editor';
import { parseLyrics } from './lrc';

/** A song's English meaning (timed lines), or null if it hasn't been translated. */
export async function getMeaning(db: Db, trackId: number): Promise<EditLine[] | null> {
  const row = await db.get<{ content: string }>(
    'SELECT content FROM lyrics_meaning WHERE track_id = ?',
    [trackId],
  );
  if (!row) return null;
  const p = parseLyrics(row.content);
  return p?.synced ? p.lines.map((l) => ({ time: l.time, text: l.text })) : null;
}

export async function setMeaning(db: Db, trackId: number, lines: EditLine[]): Promise<void> {
  await db.run(
    `INSERT INTO lyrics_meaning (track_id, content, created_at) VALUES (?, ?, ?)
     ON CONFLICT(track_id) DO UPDATE SET content = excluded.content, created_at = excluded.created_at`,
    [trackId, toLrc(lines, {}), Date.now()],
  );
}

export async function removeMeaning(db: Db, trackId: number): Promise<void> {
  await db.run('DELETE FROM lyrics_meaning WHERE track_id = ?', [trackId]);
}

/** Whisper's lines can start a little before the sung line they translate. */
const EARLY = 0.6;

/**
 * Puts each translated line under the sung line it belongs to (by time): the last lyric line that
 * starts before it. Several translated lines under one lyric line are joined; a lyric line with
 * none gets null.
 */
export function alignMeaning(
  lyrics: { time: number }[],
  meaning: { time: number | null; text: string }[],
): (string | null)[] {
  const out: string[][] = lyrics.map(() => []);
  if (!lyrics.length) return [];
  let i = 0;
  for (const m of meaning) {
    if (m.time === null) continue;
    while (i + 1 < lyrics.length && lyrics[i + 1]!.time <= m.time + EARLY) i++;
    out[i]!.push(m.text);
  }
  return out.map((xs) => (xs.length ? xs.join(' ') : null));
}
