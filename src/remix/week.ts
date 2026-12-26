import { latestWeekly, playedSince } from '../db/repos/remix';
import type { Db } from '../db/types';

/**
 * "Your week in a mix": the songs you played most in the last seven days, mixed. One is kept
 * (a new one replaces it). Pure (no native modules), so Home, the job and tests share it; the
 * automatic weekly run is in weekly.ts.
 */
export const WEEK_MS = 7 * 24 * 3600 * 1000;
export const WEEKLY_SONGS = 15;
/** Fewer different songs than this in a week isn't a mix worth making. */
export const MIN_WEEKLY_SONGS = 4;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Dec 20–26" or "Nov 27 – Dec 3": the seven days up to `now`. */
export function weekLabel(now: number): string {
  const end = new Date(now);
  const start = new Date(now - WEEK_MS + 24 * 3600 * 1000);
  const m0 = MONTHS[start.getMonth()]!;
  const m1 = MONTHS[end.getMonth()]!;
  return m0 === m1
    ? `${m0} ${start.getDate()}–${end.getDate()}`
    : `${m0} ${start.getDate()} – ${m1} ${end.getDate()}`;
}

export interface WeeklyStatus {
  songs: number;
  /** The current weekly mix, if any. */
  latest: { trackId: number; createdAt: number } | null;
  /** Enough songs played, and no weekly mix from the last six and a half days. */
  due: boolean;
}

export async function weeklyStatus(db: Db, now = Date.now()): Promise<WeeklyStatus> {
  const [songs, latest] = await Promise.all([
    playedSince(db, now - WEEK_MS, WEEKLY_SONGS),
    latestWeekly(db),
  ]);
  const fresh = !!latest && now - latest.createdAt < WEEK_MS - 12 * 3600 * 1000;
  return { songs: songs.length, latest, due: songs.length >= MIN_WEEKLY_SONGS && !fresh };
}
