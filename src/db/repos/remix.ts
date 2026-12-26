import type { Rhythm } from '../../remix/analyze';
import type { RemixPlan } from '../../remix/plan';
import { compileRules, isGroup, type RuleGroup, type SmartRules } from '../../playlists/rules';
import type { MoodId } from '../../mood/moods';
import { MAX_SONGS } from '../../remix/select';
import type { Db } from '../types';
import { releaseTypeSql, TRACK_SELECT, type TrackRow } from './library';

export type RemixKind = 'mix' | 'evolution' | 'album';

export interface Remix {
  id: number;
  trackId: number;
  kind: RemixKind;
  artistId: number | null;
  albumId: number | null;
  sources: number[];
  keepOrder: boolean;
  plan: RemixPlan;
  seed: number;
  createdAt: number;
  /** Smart remixes: the rules that choose the songs (re-evaluated by Remix again). */
  rules?: SmartRules | null;
  /** The smart playlist the rules came from. */
  rulesName?: string | null;
}

interface RemixDbRow {
  id: number;
  track_id: number;
  kind: RemixKind;
  artist_id: number | null;
  album_id: number | null;
  sources: string;
  keep_order: number;
  plan: string;
  seed: number;
  created_at: number;
  rules: string | null;
  rules_name: string | null;
}

const toRemix = (r: RemixDbRow): Remix => ({
  id: r.id,
  trackId: r.track_id,
  kind: r.kind,
  artistId: r.artist_id,
  albumId: r.album_id,
  sources: JSON.parse(r.sources) as number[],
  keepOrder: !!r.keep_order,
  plan: JSON.parse(r.plan) as RemixPlan,
  seed: r.seed,
  createdAt: r.created_at,
  rules: r.rules ? (JSON.parse(r.rules) as SmartRules) : null,
  rulesName: r.rules_name,
});

export async function getRhythm(db: Db, trackId: number, version: number): Promise<Rhythm | null> {
  const r = await db.get<{ data: string; version: number }>(
    'SELECT data, version FROM track_rhythm WHERE track_id = ?',
    [trackId],
  );
  if (!r || r.version !== version) return null;
  try {
    return JSON.parse(r.data) as Rhythm;
  } catch {
    return null;
  }
}

export async function saveRhythm(
  db: Db,
  trackId: number,
  r: Rhythm,
  now = Date.now(),
): Promise<void> {
  await db.run(
    `INSERT INTO track_rhythm (track_id, version, data, analyzed_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(track_id) DO UPDATE SET version = excluded.version, data = excluded.data,
       analyzed_at = excluded.analyzed_at`,
    [trackId, r.version, JSON.stringify(r), now],
  );
}

export async function addRemix(db: Db, r: Omit<Remix, 'id'>): Promise<number> {
  const res = await db.run(
    `INSERT INTO remixes (track_id, kind, artist_id, album_id, sources, keep_order, plan, seed, created_at,
       rules, rules_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      r.trackId,
      r.kind,
      r.artistId,
      r.albumId,
      JSON.stringify(r.sources),
      r.keepOrder ? 1 : 0,
      JSON.stringify(r.plan),
      r.seed,
      r.createdAt,
      r.rules ? JSON.stringify(r.rules) : null,
      r.rulesName ?? null,
    ],
  );
  return res.lastInsertRowId;
}

export async function getRemixByTrack(db: Db, trackId: number): Promise<Remix | null> {
  const r = await db.get<RemixDbRow>('SELECT * FROM remixes WHERE track_id = ?', [trackId]);
  return r ? toRemix(r) : null;
}

/** Track ids that are remixes (they can't be remixed again). */
export async function remixTrackIds(db: Db): Promise<Set<number>> {
  return new Set(
    (await db.all<{ id: number }>('SELECT track_id AS id FROM remixes')).map((r) => r.id),
  );
}

/** Remix songs, newest first (with their recipe, as JSON, when they have one). */
export function listRemixTracks(
  db: Db,
  limit = 20,
): Promise<(TrackRow & { kind: RemixKind; recipe: string | null })[]> {
  return db.all(
    `${TRACK_SELECT.replace('SELECT', "SELECT r.kind, json_extract(r.plan, '$.recipe') AS recipe,")}
     JOIN remixes r ON r.track_id = t.id
     ORDER BY r.created_at DESC LIMIT ?`,
    [limit],
  );
}

/**
 * The Remixes playlist: your own remixes (picked songs, smart, medleys, edits, journeys, weekly,
 * A vs B, sounds…), newest first. Evolutions and album remixes live on their artist / album.
 */
export function customRemixTracks(db: Db): Promise<TrackRow[]> {
  return db.all<TrackRow>(
    `${TRACK_SELECT} JOIN remixes r ON r.track_id = t.id WHERE r.kind = 'mix'
     ORDER BY r.created_at DESC, r.id DESC`,
  );
}

export async function latestEvolution(db: Db, artistId: number): Promise<Remix | null> {
  const r = await db.get<RemixDbRow>(
    "SELECT * FROM remixes WHERE kind = 'evolution' AND artist_id = ? ORDER BY created_at DESC LIMIT 1",
    [artistId],
  );
  return r ? toRemix(r) : null;
}

export async function latestAlbumRemix(db: Db, albumId: number): Promise<Remix | null> {
  const r = await db.get<RemixDbRow>(
    "SELECT * FROM remixes WHERE kind = 'album' AND album_id = ? ORDER BY created_at DESC LIMIT 1",
    [albumId],
  );
  return r ? toRemix(r) : null;
}

/** Remix songs made from any of `songIds`. */
export async function remixesWithSongs(db: Db, songIds: number[]): Promise<number[]> {
  if (!songIds.length) return [];
  const want = new Set(songIds);
  const rows = await db.all<{ id: number; sources: string }>(
    'SELECT track_id AS id, sources FROM remixes',
  );
  return rows
    .filter((r) => (JSON.parse(r.sources) as number[]).some((x) => want.has(x)))
    .map((r) => r.id);
}

/**
 * Remix songs replaced by a newer one: an artist has one evolution and an album one remix (the
 * latest), and there's one "Your week in a mix". Custom mixes are all kept.
 */
export async function replacedRemixTracks(db: Db): Promise<number[]> {
  const rows = await db.all<{ id: number }>(
    `SELECT r.track_id AS id FROM remixes r
     WHERE r.kind IN ('evolution', 'album') AND EXISTS (
       SELECT 1 FROM remixes n WHERE n.kind = r.kind
         AND ((r.kind = 'evolution' AND n.artist_id = r.artist_id)
           OR (r.kind = 'album' AND n.album_id = r.album_id))
         AND (n.created_at > r.created_at OR (n.created_at = r.created_at AND n.id > r.id)))
     UNION
     SELECT r.track_id AS id FROM remixes r
     WHERE ${WEEKLY} AND EXISTS (
       SELECT 1 FROM remixes n WHERE ${WEEKLY.split('r.').join('n.')}
         AND (n.created_at > r.created_at OR (n.created_at = r.created_at AND n.id > r.id)))`,
  );
  return rows.map((r) => r.id);
}

const WEEKLY = `json_extract(r.plan, '$.recipe.mode') = 'weekly'`;

/** The latest "Your week in a mix", if one was made. */
export function latestWeekly(db: Db): Promise<{ trackId: number; createdAt: number } | null> {
  return db.get(
    `SELECT r.track_id AS trackId, r.created_at AS createdAt FROM remixes r WHERE ${WEEKLY}
     ORDER BY r.created_at DESC, r.id DESC LIMIT 1`,
  );
}

/**
 * What you played most since `since` (epoch ms), most plays first (then most recent): songs
 * that can be remixed, one take of each song, at most `limit`.
 */
export async function playedSince(
  db: Db,
  since: number,
  limit: number,
): Promise<(TrackRow & { weekPlays: number })[]> {
  const rows = await db.all<TrackRow & { weekPlays: number; lastAt: number }>(
    `${TRACK_SELECT.replace(
      'SELECT',
      `SELECT (SELECT COUNT(*) FROM play_events e WHERE e.track_id = t.id AND e.played_at >= ?) AS weekPlays,
        (SELECT MAX(e.played_at) FROM play_events e WHERE e.track_id = t.id) AS lastAt,`,
    )}
     WHERE t.id IN (SELECT track_id FROM play_events WHERE played_at >= ?)
       AND t.id NOT IN (SELECT track_id FROM remixes) AND t.duration >= 45
     ORDER BY weekPlays DESC, lastAt DESC, t.id`,
    [since, since],
  );
  const seen = new Set<string>();
  const out: (TrackRow & { weekPlays: number })[] = [];
  for (const t of rows) {
    const k = `${t.title.toLowerCase().trim()}|${(t.artist ?? '').toLowerCase()}`;
    if (t.longForm || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
    if (out.length >= limit) break;
  }
  return out;
}

export interface EraSong {
  id: number;
  title: string;
  year: number;
  album: string | null;
  albumId: number | null;
  playCount: number;
  favorite: number;
  duration: number;
  /** When it joined the library (epoch ms). */
  addedAt?: number;
  /** 1 when released as a single (not on an album): it belongs to its year, not an album era. */
  single?: number;
  /** Its album's release year; a later song year means it was added to the album afterwards. */
  albumYear?: number | null;
}

/** An artist's songs with a release year (song year, else album year), oldest first. */
export async function artistSongsByYear(db: Db, artistId: number): Promise<EraSong[]> {
  return db.all<EraSong>(
    `SELECT t.id, t.title, COALESCE(t.year, al.year) AS year, al.title AS album, t.album_id AS albumId,
       t.play_count AS playCount, t.favorite, t.duration, t.added_at AS addedAt,
       (${releaseTypeSql('al')}) = 'single' AS single, al.year AS albumYear
     FROM tracks t
     LEFT JOIN albums al ON al.id = t.album_id
     WHERE COALESCE(t.year, al.year) IS NOT NULL
       AND t.id NOT IN (SELECT track_id FROM remixes)
       AND t.duration >= 60 AND t.duration < 1200
       AND (t.artist_id = ? OR EXISTS (SELECT 1 FROM track_artists ta WHERE ta.track_id = t.id AND ta.artist_id = ?))
     ORDER BY year, al.title, t.track_no`,
    [artistId, artistId],
  );
}

export interface EvolutionArtist {
  id: number;
  name: string;
  artwork: string | null;
  songs: number;
  years: number;
  first: number;
  last: number;
  plays: number;
  /** Their latest evolution remix, if made. */
  remixTrackId: number | null;
}

/** Artists with enough dated songs for an evolution remix, most played first. */
export async function evolutionArtists(db: Db, limit = 12): Promise<EvolutionArtist[]> {
  return db.all<EvolutionArtist>(
    `WITH dated AS (
       SELECT ta.artist_id AS aid, t.id, COALESCE(t.year, al.year) AS year, t.play_count AS plays
       FROM track_artists ta
       JOIN tracks t ON t.id = ta.track_id
       LEFT JOIN albums al ON al.id = t.album_id
       WHERE COALESCE(t.year, al.year) IS NOT NULL AND t.duration >= 60 AND t.duration < 1200
         AND t.id NOT IN (SELECT track_id FROM remixes)
     )
     SELECT ar.id, ar.name,
       COALESCE(ar.artwork_path, (SELECT al2.artwork_path FROM albums al2 WHERE al2.album_artist_id = ar.id
         AND al2.artwork_path IS NOT NULL ORDER BY al2.year DESC LIMIT 1)) AS artwork,
       COUNT(*) AS songs, COUNT(DISTINCT d.year) AS years, MIN(d.year) AS first, MAX(d.year) AS last,
       SUM(d.plays) AS plays,
       (SELECT r.track_id FROM remixes r WHERE r.kind = 'evolution' AND r.artist_id = ar.id
         ORDER BY r.created_at DESC LIMIT 1) AS remixTrackId
     FROM dated d JOIN artists ar ON ar.id = d.aid
     GROUP BY ar.id
     HAVING COUNT(*) >= 3 AND COUNT(DISTINCT d.year) >= 2
     ORDER BY plays DESC, songs DESC
     LIMIT ?`,
    [limit],
  );
}

export interface UndatedSong {
  id: number;
  title: string;
  artist: string | null;
  albumId: number | null;
  album: string | null;
  albumArtist: string | null;
}

/** An artist's songs with no year (song or album), for looking release years up. */
export function undatedArtistSongs(db: Db, artistId: number): Promise<UndatedSong[]> {
  return db.all<UndatedSong>(
    `SELECT t.id, t.title, ar.name AS artist, t.album_id AS albumId, al.title AS album, aa.name AS albumArtist
     FROM tracks t
     LEFT JOIN artists ar ON ar.id = t.artist_id
     LEFT JOIN albums al ON al.id = t.album_id
     LEFT JOIN artists aa ON aa.id = al.album_artist_id
     WHERE COALESCE(t.year, al.year) IS NULL
       AND t.id NOT IN (SELECT track_id FROM remixes)
       AND (t.artist_id = ? OR EXISTS (SELECT 1 FROM track_artists ta WHERE ta.track_id = t.id AND ta.artist_id = ?))
     ORDER BY al.title, t.track_no`,
    [artistId, artistId],
  );
}

/** Dates an album found online (its songs inherit it; songs' own years are kept). */
export async function setAlbumYearIfMissing(db: Db, albumId: number, year: number): Promise<void> {
  await db.run('UPDATE albums SET year = ? WHERE id = ? AND year IS NULL', [year, albumId]);
}

export async function setTrackYearIfMissing(db: Db, trackId: number, year: number): Promise<void> {
  await db.run('UPDATE tracks SET year = ? WHERE id = ? AND year IS NULL', [year, trackId]);
}

// ---------- Decade megamixes ----------

/** Songs shorter than this aren't remixed (as in the song picker). */
export const MIN_REMIX_SECONDS = 45;

/** Songs in a decade megamix. */
export const MEGAMIX_SONGS = 20;

const REMIXABLE = `t.id NOT IN (SELECT track_id FROM remixes) AND t.duration >= ${MIN_REMIX_SECONDS}`;

/** Decades of the library's dated, remixable songs (at least `min` songs each), oldest first. */
export async function remixDecades(db: Db, min = 3): Promise<{ decade: number; songs: number }[]> {
  const rows = await db.all<{ decade: number; songs: number }>(
    `SELECT (COALESCE(t.year, al.year) / 10) * 10 AS decade, COUNT(*) AS songs
     FROM tracks t LEFT JOIN albums al ON al.id = t.album_id
     WHERE COALESCE(t.year, al.year) IS NOT NULL AND ${REMIXABLE} AND t.duration < 1200
     GROUP BY decade HAVING COUNT(*) >= ? ORDER BY decade`,
    [min],
  );
  return rows.filter((r) => r.decade >= 1900);
}

/**
 * A decade megamix's songs: the decade's most played (favorites count extra), one take of each
 * song, oldest first, each with its release year.
 */
export async function decadeSongs(
  db: Db,
  decade: number,
  limit = MEGAMIX_SONGS,
): Promise<(TrackRow & { releaseYear: number })[]> {
  const rows = await db.all<TrackRow & { releaseYear: number }>(
    `${TRACK_SELECT.replace('SELECT', 'SELECT COALESCE(t.year, al.year) AS releaseYear,')}
     WHERE COALESCE(t.year, al.year) BETWEEN ? AND ? AND ${REMIXABLE}
     ORDER BY t.play_count + 5 * t.favorite DESC, t.last_played_at DESC NULLS LAST, t.id`,
    [decade, decade + 9],
  );
  const seen = new Set<string>();
  const out: (TrackRow & { releaseYear: number })[] = [];
  for (const t of rows) {
    const k = `${t.title.toLowerCase().trim()}|${(t.artist ?? '').toLowerCase()}`;
    if (t.longForm || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
    if (out.length >= limit) break;
  }
  return out.sort((a, b) => a.releaseYear - b.releaseYear || a.id - b.id);
}

// ---------- Smart remixes ----------

/** The first mood the rules ask for (not under "is not" / "is none of"), to order by its fit. */
export function rulesMood(g: RuleGroup): MoodId | null {
  for (const r of g.rules) {
    if (isGroup(r)) {
      const m = rulesMood(r);
      if (m) return m;
    } else if (r.field === 'mood') {
      if (r.op === 'is' && r.value) return String(r.value) as MoodId;
      if (r.op === 'isAnyOf' && r.values?.length) return r.values[0] as MoodId;
    }
  }
  return null;
}

/**
 * The songs a smart remix uses: those matching the rules, without remixes, long-form audio or
 * songs under 45 s. At most MAX_SONGS (or the rules' limit): the best fit for the rules' mood
 * first (or their mood sort), else the most played.
 */
export async function smartRemixSongs(
  db: Db,
  rules: SmartRules,
  { seed = 0, now = Date.now() }: { seed?: number; now?: number } = {},
): Promise<{ tracks: TrackRow[]; matched: number }> {
  const mood = rules.sort?.field === 'mood' ? (rules.sort.mood ?? null) : rulesMood(rules.root);
  const c = compileRules(
    { root: rules.root, sort: mood ? { field: 'mood', dir: 'desc', mood } : undefined },
    now,
    seed,
  );
  const orderBy = mood ? c.orderBy : 't.play_count DESC, t.last_played_at DESC NULLS LAST, t.id';
  const rows = await db.all<TrackRow>(
    `${TRACK_SELECT} WHERE ${c.where} AND t.id NOT IN (SELECT track_id FROM remixes)
       AND t.duration >= ${MIN_REMIX_SECONDS} ORDER BY ${orderBy}`,
    c.params,
  );
  const ok = rows.filter((t) => !t.longForm);
  const cap = Math.min(MAX_SONGS, rules.limit && rules.limit > 0 ? rules.limit : MAX_SONGS);
  return { tracks: ok.slice(0, cap), matched: ok.length };
}
