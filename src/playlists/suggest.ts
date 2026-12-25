import { foldText } from '../db/repos/library';
import type { Db } from '../db/types';
import type { RuleField, RuleOp } from './rules';

/** A value from your library for a text rule, with how many songs have it. */
export interface ValueSuggestion {
  value: string;
  songs: number;
  plays: number;
}

/** Text fields whose values come from the library (titles are free text). */
export type SuggestField = 'artist' | 'album' | 'albumArtist' | 'genre' | 'composer' | 'format';

export const hasSuggestions = (f: RuleField): f is SuggestField =>
  f === 'artist' ||
  f === 'album' ||
  f === 'albumArtist' ||
  f === 'genre' ||
  f === 'composer' ||
  f === 'format';

/** Each field's distinct values as the rule compiler matches them (same columns and joins). */
const VALUES_SQL: Record<SuggestField, string> = {
  // Any credited artist (track_artists), as the artist rule matches.
  artist: `SELECT ar.name AS value, COUNT(DISTINCT t.id) AS songs, SUM(t.play_count) AS plays
    FROM artists ar JOIN track_artists ta ON ta.artist_id = ar.id JOIN tracks t ON t.id = ta.track_id
    GROUP BY ar.id`,
  album: `SELECT MIN(al.title) AS value, COUNT(t.id) AS songs, SUM(t.play_count) AS plays
    FROM albums al JOIN tracks t ON t.album_id = al.id
    GROUP BY al.title COLLATE NOCASE`,
  albumArtist: `SELECT MIN(aa.name) AS value, COUNT(t.id) AS songs, SUM(t.play_count) AS plays
    FROM albums al JOIN artists aa ON aa.id = al.album_artist_id JOIN tracks t ON t.album_id = al.id
    GROUP BY aa.name COLLATE NOCASE`,
  genre: `SELECT g.name AS value, COUNT(tg.track_id) AS songs, SUM(t.play_count) AS plays
    FROM genres g JOIN track_genres tg ON tg.genre_id = g.id JOIN tracks t ON t.id = tg.track_id
    GROUP BY g.id`,
  composer: `SELECT MIN(t.composer) AS value, COUNT(*) AS songs, SUM(t.play_count) AS plays
    FROM tracks t WHERE TRIM(COALESCE(t.composer, '')) <> '' GROUP BY t.composer COLLATE NOCASE`,
  format: `SELECT UPPER(t.format) AS value, COUNT(*) AS songs, SUM(t.play_count) AS plays
    FROM tracks t GROUP BY t.format COLLATE NOCASE`,
};

/**
 * Orders values for what you typed, matching like search (accents, case and punctuation aside):
 * exact, then starts with, then a word starting with it, then anywhere; most played first within
 * each. Without text, the most played and biggest come first.
 */
export function rankSuggestions(
  rows: ValueSuggestion[],
  text: string,
  limit = 8,
): ValueSuggestion[] {
  const q = foldText(text);
  const tier = (v: string): number => {
    if (!q) return 0;
    const f = foldText(v);
    if (f === q) return 0;
    if (f.startsWith(q)) return 1;
    if (` ${f}`.includes(` ${q}`)) return 2;
    if (f.includes(q) || f.replace(/ /g, '').includes(q.replace(/ /g, ''))) return 3;
    return -1;
  };
  return rows
    .map((r) => ({ r, t: tier(r.value) }))
    .filter((x) => x.t >= 0)
    .sort(
      (a, b) =>
        a.t - b.t ||
        b.r.plays - a.r.plays ||
        b.r.songs - a.r.songs ||
        a.r.value.localeCompare(b.r.value),
    )
    .slice(0, limit)
    .map((x) => x.r);
}

/** Values from the library for a text rule, best match for `text` first. */
export async function valueSuggestions(
  db: Db,
  field: SuggestField,
  text: string,
  limit = 8,
): Promise<ValueSuggestion[]> {
  const rows = await db.all<{ value: string | null; songs: number; plays: number | null }>(
    VALUES_SQL[field],
  );
  return rankSuggestions(
    rows
      .filter((r): r is { value: string; songs: number; plays: number | null } => !!r.value?.trim())
      .map((r) => ({ value: r.value, songs: r.songs, plays: r.plays ?? 0 })),
    text,
    limit,
  );
}

/** A one-tap value for a number or date rule; `op` (and `value2`) are set too when given. */
export interface Preset {
  label: string;
  value: number;
  op?: RuleOp;
  value2?: number;
}

/** Decades your songs are from, newest first ("2010s" = year between 2010 and 2019). */
export async function decadePresets(db: Db): Promise<Preset[]> {
  const rows = await db.all<{ d: number }>(
    'SELECT DISTINCT (year / 10) * 10 AS d FROM tracks WHERE year >= 1900 ORDER BY d DESC',
  );
  return rows.map((r) => ({ label: `${r.d}s`, value: r.d, op: 'between', value2: r.d + 9 }));
}

/** Quick values for number and date fields (years come from decadePresets). */
export const PRESETS: Partial<Record<RuleField, Preset[]>> = {
  rating: [1, 2, 3, 4, 5].map((n) => ({ label: '★'.repeat(n), value: n })),
  playCount: [0, 1, 5, 10, 25, 50].map((n) => ({ label: String(n), value: n })),
  duration: [2, 3, 4, 5, 8, 10].map((m) => ({ label: `${m} min`, value: m * 60 })),
  trackNo: [1, 2, 3, 5, 10].map((n) => ({ label: `#${n}`, value: n })),
  addedAt: [
    { label: 'Week', value: 7 },
    { label: 'Month', value: 30 },
    { label: '3 months', value: 90 },
    { label: 'Year', value: 365 },
  ],
  lastPlayedAt: [
    { label: 'Week', value: 7 },
    { label: 'Month', value: 30 },
    { label: '3 months', value: 90 },
    { label: 'Year', value: 365 },
  ],
};
