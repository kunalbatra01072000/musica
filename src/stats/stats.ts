import type { Db, Param } from '../db/types';
import { TRACK_SELECT, type TrackRow } from '../db/repos/library';
import { type Mood, moodCondition, MOODS } from '../mood/moods';

/** Half-open time range in epoch ms. */
export interface Range {
  from: number;
  to: number;
}

export type RangeKind = 'week' | 'month' | 'year' | 'all';

const DAY = 86_400_000;

/** Rolling ranges for the stats screen. */
export function rangeFor(kind: RangeKind, now = Date.now()): Range {
  const end = startOfDay(now) + DAY;
  switch (kind) {
    case 'week':
      return { from: end - 7 * DAY, to: end };
    case 'month':
      return { from: end - 30 * DAY, to: end };
    case 'year':
      return { from: end - 365 * DAY, to: end };
    case 'all':
      return { from: 0, to: end };
  }
}

export function startOfDay(t: number): number {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** A calendar period for Wrapped: "2026" or "2026-12". */
export function periodRange(
  period: string,
): (Range & { label: string; kind: 'year' | 'month' }) | null {
  const y = period.match(/^(\d{4})$/);
  if (y) {
    const year = parseInt(y[1]!, 10);
    return {
      from: new Date(year, 0, 1).getTime(),
      to: new Date(year + 1, 0, 1).getTime(),
      label: String(year),
      kind: 'year',
    };
  }
  const m = period.match(/^(\d{4})-(\d{2})$/);
  if (m) {
    const year = parseInt(m[1]!, 10);
    const month = parseInt(m[2]!, 10) - 1;
    if (month < 0 || month > 11) return null;
    const from = new Date(year, month, 1);
    return {
      from: from.getTime(),
      to: new Date(year, month + 1, 1).getTime(),
      label: from.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }),
      kind: 'month',
    };
  }
  return null;
}

/**
 * Plays in range with listened seconds. Plays logged before v2 have no `listened`; finished
 * plays count the whole track and others half of it.
 */
const PLAYS = `
  WITH pe AS (
    SELECT e.id, e.track_id, e.played_at,
      COALESCE(e.listened, CASE WHEN e.completed THEN t.duration ELSE t.duration * 0.5 END) AS secs
    FROM play_events e JOIN tracks t ON t.id = e.track_id
    WHERE e.played_at >= ? AND e.played_at < ?
  )`;

const LOCAL = (fmt: string) => `strftime('${fmt}', pe.played_at / 1000, 'unixepoch', 'localtime')`;

export interface Overview {
  plays: number;
  seconds: number;
  tracks: number;
  artists: number;
  albums: number;
  /** Songs whose first-ever play falls in the range. */
  newTracks: number;
  newArtists: number;
  /** Days with at least one play. */
  days: number;
}

export async function overview(db: Db, r: Range): Promise<Overview> {
  const p: Param[] = [r.from, r.to];
  const row = await db.get<Omit<Overview, 'newTracks' | 'newArtists'>>(
    `${PLAYS}
     SELECT COUNT(*) AS plays, COALESCE(SUM(pe.secs), 0) AS seconds,
       COUNT(DISTINCT pe.track_id) AS tracks, (SELECT COUNT(DISTINCT ta.artist_id) FROM track_artists ta WHERE ta.track_id IN (SELECT track_id FROM pe)) AS artists,
       COUNT(DISTINCT t.album_id) AS albums, COUNT(DISTINCT ${LOCAL('%Y-%m-%d')}) AS days
     FROM pe JOIN tracks t ON t.id = pe.track_id`,
    p,
  );
  // First-ever play in the range: played in it and never before it (looks only at the range's
  // plays instead of grouping the whole history).
  const fresh = await db.get<{ tracks: number; artists: number }>(
    `SELECT
       (SELECT COUNT(DISTINCT e.track_id) FROM play_events e
          WHERE e.played_at >= ? AND e.played_at < ?
            AND NOT EXISTS (SELECT 1 FROM play_events p WHERE p.track_id = e.track_id AND p.played_at < ?)) AS tracks,
       (SELECT COUNT(DISTINCT ta.artist_id) FROM play_events e JOIN track_artists ta ON ta.track_id = e.track_id
          WHERE e.played_at >= ? AND e.played_at < ?
            AND NOT EXISTS (SELECT 1 FROM track_artists ta2 JOIN play_events p ON p.track_id = ta2.track_id
              WHERE ta2.artist_id = ta.artist_id AND p.played_at < ?)) AS artists`,
    [r.from, r.to, r.from, r.from, r.to, r.from],
  );
  return {
    plays: row?.plays ?? 0,
    seconds: Math.round(row?.seconds ?? 0),
    tracks: row?.tracks ?? 0,
    artists: row?.artists ?? 0,
    albums: row?.albums ?? 0,
    days: row?.days ?? 0,
    newTracks: fresh?.tracks ?? 0,
    newArtists: fresh?.artists ?? 0,
  };
}

export type TopTrack = TrackRow & { plays: number; seconds: number };

export function topTracks(db: Db, r: Range, limit = 10): Promise<TopTrack[]> {
  return db.all<TopTrack>(
    `${PLAYS}, agg AS (SELECT track_id, COUNT(*) AS plays, SUM(secs) AS seconds FROM pe GROUP BY track_id)
     ${TRACK_SELECT.replace('SELECT ', 'SELECT agg.plays, agg.seconds, ')}
     JOIN agg ON agg.track_id = t.id
     ORDER BY agg.plays DESC, agg.seconds DESC, t.title COLLATE NOCASE LIMIT ?`,
    [r.from, r.to, limit],
  );
}

export interface TopArtist {
  id: number;
  name: string;
  plays: number;
  seconds: number;
  artwork: string | null;
}

export function topArtists(db: Db, r: Range, limit = 10): Promise<TopArtist[]> {
  return db.all<TopArtist>(
    `${PLAYS}
     SELECT ar.id, ar.name, COUNT(*) AS plays, SUM(pe.secs) AS seconds,
       COALESCE(ar.artwork_path, (SELECT al.artwork_path FROM track_artists ta2 JOIN tracks t2 ON t2.id = ta2.track_id JOIN albums al ON al.id = t2.album_id
         WHERE ta2.artist_id = ar.id AND al.artwork_path IS NOT NULL
         ORDER BY t2.play_count DESC LIMIT 1)) AS artwork
     FROM pe JOIN track_artists ta ON ta.track_id = pe.track_id JOIN artists ar ON ar.id = ta.artist_id
     GROUP BY ar.id ORDER BY seconds DESC, plays DESC LIMIT ?`,
    [r.from, r.to, limit],
  );
}

export interface TopAlbum {
  id: number;
  title: string;
  albumArtist: string | null;
  artwork: string | null;
  year: number | null;
  plays: number;
  seconds: number;
}

export function topAlbums(db: Db, r: Range, limit = 10): Promise<TopAlbum[]> {
  return db.all<TopAlbum>(
    `${PLAYS}
     SELECT al.id, al.title, aa.name AS albumArtist, al.artwork_path AS artwork, al.year,
       COUNT(*) AS plays, SUM(pe.secs) AS seconds
     FROM pe JOIN tracks t ON t.id = pe.track_id JOIN albums al ON al.id = t.album_id
     LEFT JOIN artists aa ON aa.id = al.album_artist_id
     GROUP BY al.id ORDER BY seconds DESC, plays DESC LIMIT ?`,
    [r.from, r.to, limit],
  );
}

export interface TopGenre {
  name: string;
  seconds: number;
  /** Fraction of the listening time that had any genre. */
  share: number;
}

export async function topGenres(db: Db, r: Range, limit = 8): Promise<TopGenre[]> {
  const rows = await db.all<{ name: string; seconds: number }>(
    `${PLAYS}
     SELECT g.name, SUM(pe.secs) AS seconds
     FROM pe JOIN track_genres tg ON tg.track_id = pe.track_id JOIN genres g ON g.id = tg.genre_id
     GROUP BY g.id ORDER BY seconds DESC`,
    [r.from, r.to],
  );
  const total = rows.reduce((n, g) => n + g.seconds, 0) || 1;
  return rows.slice(0, limit).map((g) => ({ ...g, share: g.seconds / total }));
}

export interface MoodShare {
  mood: Mood;
  seconds: number;
  /** Fraction of the time spent in any mood (a song can fit more than one). */
  share: number;
}

/** Listening time per mood (from the on-device mood analysis, or genres for unanalysed songs). */
export async function topMoods(db: Db, r: Range): Promise<MoodShare[]> {
  // One pass over the plays, a column per mood.
  const sums = await db.get<Record<string, number | null>>(
    `${PLAYS} SELECT ${MOODS.map((m, i) => `SUM(CASE WHEN ${moodCondition(m)} THEN pe.secs END) AS m${i}`).join(', ')}
     FROM pe JOIN tracks t ON t.id = pe.track_id`,
    [r.from, r.to],
  );
  const rows: { mood: Mood; seconds: number }[] = [];
  MOODS.forEach((mood, i) => {
    const seconds = sums?.[`m${i}`] ?? 0;
    if (seconds) rows.push({ mood, seconds });
  });
  const total = rows.reduce((n, m) => n + m.seconds, 0) || 1;
  return rows
    .sort((a, b) => b.seconds - a.seconds)
    .map((m) => ({ ...m, share: m.seconds / total }));
}

export interface DecadeShare {
  /** 1990 for the 1990s. */
  decade: number;
  seconds: number;
  /** Fraction of the listening time on songs with a year. */
  share: number;
}

/** Which eras you listened to, by the songs' release years. */
export async function topDecades(db: Db, r: Range): Promise<DecadeShare[]> {
  const rows = await db.all<{ decade: number; seconds: number }>(
    `${PLAYS} SELECT (t.year / 10) * 10 AS decade, SUM(pe.secs) AS seconds
     FROM pe JOIN tracks t ON t.id = pe.track_id WHERE t.year >= 1900
     GROUP BY decade ORDER BY seconds DESC`,
    [r.from, r.to],
  );
  const total = rows.reduce((n, d) => n + d.seconds, 0) || 1;
  return rows.map((d) => ({ ...d, share: d.seconds / total }));
}

/** The song you played most in a single day ("2026-03-14"), if it was on repeat (3+ plays). */
export async function onRepeat(
  db: Db,
  r: Range,
): Promise<(TrackRow & { plays: number; day: string }) | null> {
  const row = await db.get<TrackRow & { plays: number; day: string }>(
    `${PLAYS}, d AS (
       SELECT pe.track_id, ${LOCAL('%Y-%m-%d')} AS day, COUNT(*) AS plays, MAX(pe.played_at) AS last
       FROM pe GROUP BY pe.track_id, day ORDER BY plays DESC, last DESC LIMIT 1)
     ${TRACK_SELECT.replace('SELECT ', 'SELECT d.plays, d.day, ')} JOIN d ON d.track_id = t.id`,
    [r.from, r.to],
  );
  return row && row.plays >= 3 ? row : null;
}

/** Your most played song in the range that matches `where` (SQL over tracks alias `t`). */
export function topTrackWhere(
  db: Db,
  r: Range,
  where: string,
  params: Param[] = [],
): Promise<TrackRow | null> {
  return db.get<TrackRow>(
    `${PLAYS}, agg AS (SELECT track_id, COUNT(*) AS plays, SUM(secs) AS seconds FROM pe GROUP BY track_id)
     ${TRACK_SELECT} JOIN agg ON agg.track_id = t.id WHERE ${where}
     ORDER BY agg.plays DESC, agg.seconds DESC LIMIT 1`,
    [r.from, r.to, ...params],
  );
}

/** The first song you played in the range. */
export function firstSong(db: Db, r: Range): Promise<TrackRow | null> {
  return db.get<TrackRow>(
    `${TRACK_SELECT} JOIN (SELECT track_id FROM play_events WHERE played_at >= ? AND played_at < ?
       ORDER BY played_at LIMIT 1) f ON f.track_id = t.id`,
    [r.from, r.to],
  );
}

export interface KaraokeStats {
  /** Recordings kept. */
  takes: number;
  /** Time sung (length of the takes). */
  seconds: number;
  songs: number;
  averageScore: number | null;
  best: { id: number; title: string; score: number } | null;
  mostSung: { trackId: number; title: string; takes: number } | null;
  /** Songs made ready for karaoke. */
  prepared: number;
}

/** Studio: takes recorded, scores and songs prepared in the range. */
export async function karaokeStats(db: Db, r: Range): Promise<KaraokeStats> {
  const p: Param[] = [r.from, r.to];
  const sum = await db.get<{ takes: number; seconds: number; songs: number; avg: number | null }>(
    `SELECT COUNT(*) AS takes, COALESCE(SUM(duration), 0) AS seconds,
       COUNT(DISTINCT COALESCE(track_id, -id)) AS songs, AVG(score) AS avg
     FROM recordings WHERE created_at >= ? AND created_at < ?`,
    p,
  );
  const best = await db.get<{ id: number; title: string; score: number }>(
    `SELECT id, title, score FROM recordings
     WHERE created_at >= ? AND created_at < ? AND score IS NOT NULL
     ORDER BY score DESC, created_at LIMIT 1`,
    p,
  );
  const most = await db.get<{ trackId: number; title: string; takes: number }>(
    `SELECT r.track_id AS trackId, COALESCE(t.title, r.title) AS title, COUNT(*) AS takes
     FROM recordings r LEFT JOIN tracks t ON t.id = r.track_id
     WHERE r.created_at >= ? AND r.created_at < ? AND r.track_id IS NOT NULL
     GROUP BY r.track_id ORDER BY takes DESC, MAX(r.created_at) DESC LIMIT 1`,
    p,
  );
  const prepared = await db.get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM studio_assets WHERE prepared_at >= ? AND prepared_at < ?',
    p,
  );
  return {
    takes: sum?.takes ?? 0,
    seconds: Math.round(sum?.seconds ?? 0),
    songs: sum?.songs ?? 0,
    averageScore: sum?.avg != null ? Math.round(sum.avg) : null,
    best: best ?? null,
    mostSung: most && most.takes > 1 ? most : null,
    prepared: prepared?.n ?? 0,
  };
}

export type Bucket = 'day' | 'month' | 'year';

const BUCKET_FMT: Record<Bucket, string> = { day: '%Y-%m-%d', month: '%Y-%m', year: '%Y' };

const pad = (n: number) => String(n).padStart(2, '0');
export function bucketKey(t: number, bucket: Bucket): string {
  const d = new Date(t);
  if (bucket === 'year') return String(d.getFullYear());
  if (bucket === 'month') return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Listening seconds per local day / month / year, including empty buckets. */
export async function activity(
  db: Db,
  r: Range,
  bucket: Bucket,
): Promise<{ key: string; seconds: number }[]> {
  const rows = await db.all<{ key: string; seconds: number }>(
    `${PLAYS} SELECT ${LOCAL(BUCKET_FMT[bucket])} AS key, SUM(pe.secs) AS seconds FROM pe GROUP BY key ORDER BY key`,
    [r.from, r.to],
  );
  const byKey = new Map(rows.map((x) => [x.key, x.seconds]));
  let from = r.from;
  if (!from) {
    // "All time": start at the first play.
    if (!rows.length) return [];
    const first = rows[0]!.key.split('-').map(Number);
    from = new Date(first[0]!, (first[1] ?? 1) - 1, first[2] ?? 1).getTime();
  }
  const out: { key: string; seconds: number }[] = [];
  const d = new Date(from);
  d.setHours(12, 0, 0, 0);
  if (bucket !== 'day') d.setDate(1);
  if (bucket === 'year') d.setMonth(0);
  for (let guard = 0; d.getTime() < r.to && guard < 4000; guard++) {
    const key = bucketKey(d.getTime(), bucket);
    out.push({ key, seconds: byKey.get(key) ?? 0 });
    if (bucket === 'day') d.setDate(d.getDate() + 1);
    else if (bucket === 'month') d.setMonth(d.getMonth() + 1);
    else d.setFullYear(d.getFullYear() + 1);
  }
  return out;
}

/** Listening seconds per local hour of day (24) and weekday (7, Sunday first). */
export async function rhythm(db: Db, r: Range): Promise<{ hours: number[]; weekdays: number[] }> {
  const rows = await db.all<{ h: string; w: string; seconds: number }>(
    `${PLAYS} SELECT ${LOCAL('%H')} AS h, ${LOCAL('%w')} AS w, SUM(pe.secs) AS seconds FROM pe GROUP BY h, w`,
    [r.from, r.to],
  );
  const hours = new Array<number>(24).fill(0);
  const weekdays = new Array<number>(7).fill(0);
  for (const x of rows) {
    hours[parseInt(x.h, 10)]! += x.seconds;
    weekdays[parseInt(x.w, 10)]! += x.seconds;
  }
  return { hours, weekdays };
}

/** Current and longest runs of consecutive days with at least one play (optionally within a range). */
export async function streaks(
  db: Db,
  now = Date.now(),
  r?: Range,
): Promise<{ current: number; longest: number }> {
  const rows = await db.all<{ d: string }>(
    `SELECT DISTINCT strftime('%Y-%m-%d', played_at / 1000, 'unixepoch', 'localtime') AS d
     FROM play_events WHERE played_at >= ? AND played_at < ? ORDER BY d`,
    [r?.from ?? 0, r?.to ?? Number.MAX_SAFE_INTEGER],
  );
  const days = rows.map((x) => {
    const [y, m, d] = x.d.split('-').map(Number);
    return Math.round(new Date(y!, m! - 1, d!, 12).getTime() / DAY);
  });
  let longest = 0;
  let run = 0;
  for (let i = 0; i < days.length; i++) {
    run = i > 0 && days[i]! - days[i - 1]! === 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
  }
  const today = Math.round(new Date(new Date(now).setHours(12, 0, 0, 0)).getTime() / DAY);
  const last = days.at(-1);
  const current = last !== undefined && today - last <= 1 ? run : 0;
  return { current, longest };
}

export interface Persona {
  title: string;
  subtitle: string;
  icon: 'sunny' | 'partly-sunny' | 'moon' | 'cloudy-night';
}

const BLOCKS: (Persona & { hours: number[] })[] = [
  {
    title: 'Early bird',
    subtitle: 'Mornings are your soundtrack',
    icon: 'sunny',
    hours: [5, 6, 7, 8, 9, 10],
  },
  {
    title: 'Daytime listener',
    subtitle: 'Music keeps your day moving',
    icon: 'partly-sunny',
    hours: [11, 12, 13, 14, 15, 16],
  },
  {
    title: 'Evening unwinder',
    subtitle: 'You press play as the day winds down',
    icon: 'cloudy-night',
    hours: [17, 18, 19, 20, 21],
  },
  {
    title: 'Night owl',
    subtitle: 'Your best listening happens after dark',
    icon: 'moon',
    hours: [22, 23, 0, 1, 2, 3, 4],
  },
];

/** Names the listening habit from the busiest part of the day. */
export function persona(hours: number[]): Persona | null {
  if (!hours.some((h) => h > 0)) return null;
  // Average per hour, so the 7-hour night block isn't favoured.
  let best = BLOCKS[0]!;
  let bestAvg = -1;
  for (const b of BLOCKS) {
    const avg = b.hours.reduce((n, h) => n + (hours[h] ?? 0), 0) / b.hours.length;
    if (avg > bestAvg) {
      best = b;
      bestAvg = avg;
    }
  }
  return { title: best.title, subtitle: best.subtitle, icon: best.icon };
}

/** "12 h 5 min", "48 min", "1,204 h"; under a minute, "40 s". */
export function fmtListening(seconds: number): string {
  if (seconds > 0 && seconds < 60) return `${Math.round(seconds)} s`;
  const mins = Math.round(seconds / 60);
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h >= 100 || !m ? `${h.toLocaleString()} h` : `${h} h ${m} min`;
}

/** Whether there is enough history for a Wrapped story (listening, or a few karaoke takes). */
export async function hasWrapped(db: Db, r: Range): Promise<boolean> {
  const row = await db.get<{ n: number; takes: number }>(
    `SELECT (SELECT COUNT(*) FROM play_events WHERE played_at >= ? AND played_at < ?) AS n,
       (SELECT COUNT(*) FROM recordings WHERE created_at >= ? AND created_at < ?) AS takes`,
    [r.from, r.to, r.from, r.to],
  );
  return (row?.n ?? 0) >= 5 || (row?.takes ?? 0) >= 3;
}
