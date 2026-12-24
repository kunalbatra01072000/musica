import type { Db } from '../db/types';
import { queryRules, type TrackRow } from '../db/repos/library';
import { type Mood, moodById, MOODS } from '../mood/moods';
import { compileRules, type SmartRules } from './rules';

/** Auto-generated "special albums": virtual collections defined as smart rules (no stored rows). */
export interface Collection {
  key: string;
  title: string;
  subtitle: string;
  icon: string;
  /** Gradient used when there is no artwork mosaic. */
  colors: [string, string];
  rules: SmartRules;
  /** Shuffle seed changes daily for mixes so they feel fresh but stay stable within a day. */
  daily?: boolean;
}

const all = (rules: SmartRules['root']['rules']): SmartRules['root'] => ({ match: 'all', rules });

export const BASE_COLLECTIONS: Collection[] = [
  {
    key: 'most-played',
    title: 'On Repeat',
    subtitle: 'Most played',
    icon: 'flame',
    colors: ['#FF5F6D', '#FFC371'],
    rules: { root: all([{ field: 'playCount', op: 'gt', value: 0 }]), sort: { field: 'playCount', dir: 'desc' }, limit: 50 },
  },
  {
    key: 'recently-added',
    title: 'Fresh',
    subtitle: 'Recently added',
    icon: 'sparkles',
    colors: ['#43CEA2', '#185A9D'],
    rules: { root: all([]), sort: { field: 'addedAt', dir: 'desc' }, limit: 50 },
  },
  {
    key: 'recently-played',
    title: 'Rewind',
    subtitle: 'Recently played',
    icon: 'time',
    colors: ['#7F7FD5', '#86A8E7'],
    rules: {
      root: all([{ field: 'lastPlayedAt', op: 'inLast', value: 3650 }]),
      sort: { field: 'lastPlayedAt', dir: 'desc' },
      limit: 50,
    },
  },
  {
    key: 'favorites',
    title: 'Loved',
    subtitle: 'Favorites',
    icon: 'heart',
    colors: ['#F857A6', '#FF5858'],
    rules: { root: all([{ field: 'favorite', op: 'isTrue' }]), sort: { field: 'title', dir: 'asc' } },
  },
  {
    key: 'never-played',
    title: 'Unheard',
    subtitle: 'Never played',
    icon: 'ear',
    colors: ['#00C6FF', '#0072FF'],
    rules: { root: all([{ field: 'playCount', op: 'eq', value: 0 }]), sort: { field: 'random', dir: 'asc' } },
    daily: true,
  },
];

const DECADE_COLORS: [string, string][] = [
  ['#F7971E', '#FFD200'],
  ['#C33764', '#1D2671'],
  ['#11998E', '#38EF7D'],
  ['#FC466B', '#3F5EFB'],
  ['#8E2DE2', '#4A00E0'],
  ['#FF512F', '#DD2476'],
];

export const decadeCollection = (decade: number): Collection => ({
  key: `decade-${decade}`,
  title: `${String(decade).slice(2)}s`,
  subtitle: `${decade}–${decade + 9}`,
  icon: 'calendar',
  colors: DECADE_COLORS[Math.floor(decade / 10) % DECADE_COLORS.length]!,
  rules: {
    root: all([{ field: 'year', op: 'between', value: decade, value2: decade + 9 }]),
    sort: { field: 'random', dir: 'asc' },
  },
  daily: true,
});

const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
const GENRE_COLORS: [string, string][] = [
  ['#654EA3', '#EAAFC8'],
  ['#FF416C', '#FF4B2B'],
  ['#0F2027', '#2C5364'],
  ['#56AB2F', '#A8E063'],
  ['#DA22FF', '#9733EE'],
  ['#F2994A', '#F2C94C'],
  ['#2193B0', '#6DD5ED'],
  ['#CC2B5E', '#753A88'],
];

export const genreCollection = (name: string): Collection => ({
  key: `genre-${encodeURIComponent(name)}`,
  title: `${name} Mix`,
  subtitle: 'Daily mix',
  icon: 'musical-notes',
  colors: GENRE_COLORS[hash(name) % GENRE_COLORS.length]!,
  rules: { root: all([{ field: 'genre', op: 'is', value: name }]), sort: { field: 'random', dir: 'asc' }, limit: 60 },
  daily: true,
});

/** A mood mix ("Feeling low", "Dance", …): the songs that fit the mood best, best first. */
export const moodCollection = (m: Mood): Collection => ({
  key: `mood-${m.id}`,
  title: m.title,
  subtitle: m.subtitle,
  icon: m.icon,
  colors: m.colors,
  rules: {
    root: all([{ field: 'mood', op: 'is', value: m.id }]),
    sort: { field: 'mood', dir: 'desc', mood: m.id },
    limit: 80,
  },
  daily: true,
});

export const daySeed = (now = Date.now()) => Math.floor(now / 86_400_000);

export function collectionFromKey(key: string): Collection | null {
  const base = BASE_COLLECTIONS.find((c) => c.key === key);
  if (base) return base;
  const d = key.match(/^decade-(\d{4})$/);
  if (d) return decadeCollection(parseInt(d[1]!, 10));
  const g = key.match(/^genre-(.+)$/);
  if (g) return genreCollection(decodeURIComponent(g[1]!));
  const m = key.match(/^mood-(.+)$/);
  const mood = m ? moodById(m[1]!) : undefined;
  if (mood) return moodCollection(mood);
  return null;
}

export interface CollectionSummary extends Collection {
  count: number;
  covers: string[];
}

/** Songs looked at for a collection's cover mosaic. */
const PREVIEW = 24;

/**
 * Count and covers of a collection in one query: the first `PREVIEW` songs in the collection's
 * order (covers come from those, as on the collection screen) plus the total number of matches.
 * Null when it has no songs.
 */
async function summarize(db: Db, c: Collection, now: number): Promise<CollectionSummary | null> {
  const r = compileRules(c.rules, now, c.daily ? daySeed(now) : 0);
  const rows = await db.all<{ artwork: string | null; n: number }>(
    `SELECT COALESCE(t.artwork_path, al.artwork_path) AS artwork, COUNT(*) OVER () AS n
     FROM tracks t LEFT JOIN artists ar ON ar.id = t.artist_id LEFT JOIN albums al ON al.id = t.album_id
     LEFT JOIN artists aa ON aa.id = al.album_artist_id
     WHERE ${r.where} ORDER BY ${r.orderBy} LIMIT ${PREVIEW}`,
    r.params,
  );
  const total = rows[0]?.n ?? 0;
  const count = r.limit ? Math.min(total, r.limit) : total;
  if (!count) return null;
  const covers = [...new Set(rows.map((t) => t.artwork).filter((a): a is string => !!a))].slice(0, 4);
  return { ...c, count, covers };
}

/** Summaries of `defs`, in order, leaving out empty ones. */
async function summarizeAll(db: Db, defs: Collection[], now: number): Promise<CollectionSummary[]> {
  const all = await Promise.all(defs.map((c) => summarize(db, c, now)));
  return all.filter((c): c is CollectionSummary => !!c);
}

/** Lists non-empty collections for the Home screen. */
export async function listCollections(db: Db, now = Date.now()): Promise<CollectionSummary[]> {
  const decades = await db.all<{ d: number }>(
    'SELECT DISTINCT (year / 10) * 10 AS d FROM tracks WHERE year IS NOT NULL AND year > 1900 ORDER BY d DESC',
  );
  const genres = await db.all<{ name: string }>(
    `SELECT g.name FROM genres g JOIN track_genres tg ON tg.genre_id = g.id
     GROUP BY g.id HAVING COUNT(*) >= 3 ORDER BY COUNT(*) DESC LIMIT 8`,
  );
  const defs = [
    ...BASE_COLLECTIONS,
    ...genres.map((g) => genreCollection(g.name)),
    ...decades.map((d) => decadeCollection(d.d)),
  ];
  return summarizeAll(db, defs, now);
}

/** Mood mixes for Home and the car, in MOODS order; moods with no fitting songs are left out. */
export async function listMoods(db: Db, now = Date.now()): Promise<CollectionSummary[]> {
  return summarizeAll(db, MOODS.map(moodCollection), now);
}

export function collectionTracks(db: Db, c: Collection, now = Date.now()): Promise<TrackRow[]> {
  return queryRules(db, c.rules, c.daily ? daySeed(now) : 0, now);
}
