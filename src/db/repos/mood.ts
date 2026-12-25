import { type MoodId, moodById, moodCondition, MOODS } from '../../mood/moods';
import type { Db } from '../types';

export interface SongMood {
  /** The song's mood: the one you picked, else the mood it fits best; null when none fits. */
  mood: MoodId | null;
  /** True when you picked it (tracks.mood_user). */
  picked: boolean;
}

/**
 * A song's mood as mood mixes, smart playlists and search see it (moodCondition). When it fits
 * several moods, the one with the best score; songs without a mood analysis are matched by genre,
 * so the first fitting mood wins.
 */
export async function songMood(
  db: Db,
  trackId: number,
  { ignorePick = false }: { ignorePick?: boolean } = {},
): Promise<SongMood> {
  const own = await db.get<{ mood: string | null }>(
    'SELECT mood_user AS mood FROM tracks WHERE id = ?',
    [trackId],
  );
  if (!own) return { mood: null, picked: false };
  const picked = own.mood ? moodById(own.mood) : undefined;
  if (picked && !ignorePick) return { mood: picked.id, picked: true };
  const row = await db.get<Record<string, number>>(
    `SELECT ${MOODS.map(
      (
        m,
        i,
      ) => `CASE WHEN ${moodCondition(m, ignorePick)} THEN COALESCE((SELECT ${m.score} FROM track_mood m
          WHERE m.track_id = t.id AND m.happy IS NOT NULL), 0) ELSE -1 END AS m${i}`,
    ).join(', ')}
     FROM tracks t WHERE t.id = ?`,
    [trackId],
  );
  let best: MoodId | null = null;
  let bestScore = -1;
  for (const [i, m] of MOODS.entries()) {
    const s = row?.[`m${i}`] ?? -1;
    if (s > bestScore) {
      best = m.id;
      bestScore = s;
    }
  }
  return { mood: best, picked: false };
}

/** Picks the songs' mood (null: back to the analysed one). It wins over analysis and lookups. */
export async function setSongMood(db: Db, ids: number[], mood: MoodId | null): Promise<void> {
  if (!ids.length) return;
  await db.run(`UPDATE tracks SET mood_user = ? WHERE id IN (${ids.map(() => '?').join(',')})`, [
    mood,
    ...ids,
  ]);
}
