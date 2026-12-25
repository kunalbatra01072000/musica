import type { Db } from '../db/types';
import { useLibraryVersion } from '../store/library';
import type { PlayKind } from './grammar';
import { coreTitle, matchScore, type Prepared, prepare } from './phonetic';

/**
 * The voice index: every name you can ask for (songs, albums, artists, playlists, remixes,
 * genres) prepared for fuzzy matching, and the ranking that turns a spoken name into one of them.
 */

export interface Entity {
  kind: PlayKind;
  id: number;
  name: string;
  /** Artist (songs, albums, remixes) for "X by Y" and for display. */
  artist: string | null;
  plays: number;
  /** Albums: song count (a single plays like its song). */
  count?: number;
  /** Smart playlists pick their own songs (nothing can be added). */
  smart?: boolean;
  /** Songs: their album; songs and albums: the year. Told apart on "Which one?". */
  album?: string | null;
  year?: number | null;
  /** Last played (ms), for the recognizer's hints. */
  recent?: number | null;
  /** `scoped` names count only when asked for this kind ("play the Arijit Singh remix"). */
  names: { p: Prepared; weight: number; scoped?: boolean }[];
  /** The name without "(From …)", "feat. …" (folded): the same thing under another kind. */
  core: string;
  artistP: Prepared | null;
}

export interface Candidate {
  entity: Entity;
  score: number;
}

export interface EntityRow {
  kind: PlayKind;
  id: number;
  name: string;
  artist?: string | null;
  plays?: number | null;
  count?: number | null;
  smart?: boolean;
  album?: string | null;
  year?: number | null;
  recent?: number | null;
  /** Other names this can be asked for by ("Arijit Singh evolution"). */
  alts?: string[];
  /** Names that count only when this kind is asked for (a remix by its artist's name). */
  scoped?: string[];
}

export function makeEntity(r: EntityRow): Entity {
  const names: Entity['names'] = [{ p: prepare(r.name), weight: 1 }];
  const core = coreTitle(r.name);
  if (core && core !== r.name) names.push({ p: prepare(core), weight: 0.99 });
  if ((r.kind === 'song' || r.kind === 'remix') && r.artist)
    names.push({ p: prepare(`${core || r.name} ${r.artist}`), weight: 0.97 });
  for (const a of r.alts ?? []) names.push({ p: prepare(a), weight: 0.99 });
  for (const a of r.scoped ?? []) names.push({ p: prepare(a), weight: 0.99, scoped: true });
  return {
    kind: r.kind,
    id: r.id,
    name: r.name,
    artist: r.artist ?? null,
    plays: r.plays ?? 0,
    count: r.count ?? undefined,
    smart: r.smart ?? false,
    album: r.album ?? null,
    year: r.year ?? null,
    recent: r.recent ?? null,
    names,
    core: prepare(core || r.name).folded,
    artistP: r.artist ? prepare(r.artist) : null,
  };
}

export class VoiceIndex {
  readonly entities: Entity[];
  constructor(rows: EntityRow[]) {
    this.entities = rows.filter((r) => r.name.trim()).map(makeEntity);
  }
}

/** Same-name ties go to the broader thing ("Coldplay" the artist), but a single plays as its song. */
function kindWeight(e: Entity): number {
  switch (e.kind) {
    case 'artist':
    case 'playlist':
      return 1;
    case 'album':
      return (e.count ?? 2) <= 1 ? 0.98 : 0.995;
    case 'song':
    case 'remix':
      return 0.99;
    case 'genre':
      return 0.97;
  }
}

const popularity = (plays: number) => Math.min(0.015, Math.log10(1 + Math.max(0, plays)) * 0.006);

/** Ranks the index for a spoken name, best first. */
export function rank(
  index: VoiceIndex,
  query: string,
  kinds: PlayKind[] | 'any',
  by?: string,
  limit = 8,
): Candidate[] {
  const q = prepare(query);
  if (!q.folded) return [];
  const byP = by ? prepare(by) : null;
  const out: Candidate[] = [];
  for (const e of index.entities) {
    if (kinds !== 'any' && !kinds.includes(e.kind)) continue;
    let s = 0;
    for (const n of e.names) {
      if ((n.weight < 1 && s >= n.weight) || (n.scoped && kinds === 'any')) continue;
      s = Math.max(s, matchScore(q, n.p) * n.weight);
    }
    if (s < 0.6) continue;
    if (byP) {
      if (!e.artistP) continue;
      const a = matchScore(byP, e.artistP);
      if (a < 0.75) continue;
      s = 0.75 * s + 0.25 * a;
    }
    out.push({ entity: e, score: s * kindWeight(e) + popularity(e.plays) });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, limit);
}

export type Decision =
  | { kind: 'match'; entity: Entity; score: number }
  | { kind: 'choose'; options: Candidate[] }
  | { kind: 'none'; near: Candidate[] };

/** Scores at or above this play right away (a clear winner); below `MIN` nothing matches. */
export const SURE = 0.86;
export const MIN = 0.78;

/**
 * Picks the match, or asks which one when names are about as close (two songs called "Kesariya",
 * or "Tum Hi Ho" and "Tu Hi Ho"). The same name as a different kind of thing isn't a question:
 * the kind order decides.
 */
export function decide(cands: Candidate[], sure = SURE): Decision {
  const best = cands[0];
  if (!best || best.score < MIN) return { kind: 'none', near: cands.slice(0, 3) };
  const rivals = cands
    .slice(1)
    .filter(
      (c) =>
        c.score >= best.score - 0.03 &&
        (c.entity.kind === best.entity.kind || c.entity.core !== best.entity.core),
    );
  // A part of a name ("Arijit" for "Arijit Singh") is enough when nothing else comes close.
  const clear = !cands[1] || cands[1].score < best.score - 0.1;
  if (!rivals.length && (best.score >= sure || clear))
    return { kind: 'match', entity: best.entity, score: best.score };
  return { kind: 'choose', options: [best, ...rivals].slice(0, 3) };
}

// ---------- Loading from the library ----------

export async function loadEntities(db: Db): Promise<EntityRow[]> {
  const [songs, remixes, albums, artists, playlists, genres] = await Promise.all([
    db.all<{
      id: number;
      name: string;
      artist: string | null;
      plays: number;
      album: string | null;
      year: number | null;
      recent: number | null;
    }>(
      `SELECT t.id, t.title AS name, ar.name AS artist, t.play_count AS plays, al.title AS album,
         COALESCE(t.year, al.year) AS year, t.last_played_at AS recent
       FROM tracks t LEFT JOIN artists ar ON ar.id = t.artist_id LEFT JOIN albums al ON al.id = t.album_id
       WHERE t.id NOT IN (SELECT track_id FROM remixes)`,
    ),
    db.all<{
      id: number;
      name: string;
      artist: string | null;
      plays: number;
      kind: string;
      artistName: string | null;
      albumTitle: string | null;
    }>(
      `SELECT t.id, t.title AS name, ar.name AS artist, t.play_count AS plays, r.kind,
         ra.name AS artistName, ral.title AS albumTitle
       FROM remixes r JOIN tracks t ON t.id = r.track_id
       LEFT JOIN artists ar ON ar.id = t.artist_id
       LEFT JOIN artists ra ON ra.id = r.artist_id
       LEFT JOIN albums ral ON ral.id = r.album_id`,
    ),
    db.all<{
      id: number;
      name: string;
      artist: string | null;
      plays: number;
      count: number;
      year: number | null;
      recent: number | null;
    }>(
      `SELECT al.id, al.title AS name, aa.name AS artist, SUM(t.play_count) AS plays, COUNT(t.id) AS count,
         al.year AS year, MAX(t.last_played_at) AS recent
       FROM albums al JOIN tracks t ON t.album_id = al.id
       LEFT JOIN artists aa ON aa.id = al.album_artist_id
       GROUP BY al.id`,
    ),
    db.all<{ id: number; name: string; plays: number; recent: number | null }>(
      `SELECT ar.id, ar.name, SUM(t.play_count) AS plays, MAX(t.last_played_at) AS recent
       FROM artists ar JOIN track_artists ta ON ta.artist_id = ar.id JOIN tracks t ON t.id = ta.track_id
       GROUP BY ar.id`,
    ),
    db.all<{ id: number; name: string; type: string }>('SELECT id, name, type FROM playlists'),
    db.all<{ id: number; name: string; plays: number }>(
      `SELECT g.id, g.name, SUM(t.play_count) AS plays
       FROM genres g JOIN track_genres tg ON tg.genre_id = g.id JOIN tracks t ON t.id = tg.track_id
       GROUP BY g.id`,
    ),
  ]);
  const remixNames = (r: (typeof remixes)[number]) => {
    const alts: string[] = [];
    const scoped: string[] = [];
    if (r.kind === 'evolution' && r.artistName) {
      alts.push(`${r.artistName} evolution`, `${r.artistName} remix`);
      scoped.push(r.artistName);
    }
    if (r.kind === 'album' && r.albumTitle) {
      alts.push(`${r.albumTitle} remix`, `${r.albumTitle} album remix`);
      scoped.push(r.albumTitle);
    }
    return { alts, scoped };
  };
  return [
    ...songs.map((r) => ({ ...r, kind: 'song' as const })),
    ...remixes.map((r) => ({
      id: r.id,
      name: r.name,
      artist: r.artist,
      plays: r.plays,
      kind: 'remix' as const,
      ...remixNames(r),
    })),
    ...albums.map((r) => ({ ...r, kind: 'album' as const })),
    ...artists.map((r) => ({ ...r, kind: 'artist' as const })),
    ...playlists.map((r) => ({
      id: r.id,
      name: r.name,
      smart: r.type === 'smart',
      kind: 'playlist' as const,
    })),
    ...genres.map((r) => ({ ...r, kind: 'genre' as const })),
  ];
}

/**
 * Names the recognizer should expect (it takes about 100): first `first` (the playing song's
 * artist and album, learned names), then playlists, what was played lately, and the most
 * played. The list follows your listening, so it rotates as you play other music.
 */
export function hintNames(index: VoiceIndex, first: string[], limit = 100): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (name: string | null | undefined) => {
    if (!name || out.length >= limit) return;
    const n = coreTitle(name) || name;
    const key = prepare(n).folded;
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(n);
  };
  first.forEach(add);
  const named = index.entities.filter((e) => e.kind === 'artist' || e.kind === 'album');
  index.entities.filter((e) => e.kind === 'playlist').forEach((e) => add(e.name));
  [...named]
    .filter((e) => e.recent)
    .sort((a, b) => (b.recent ?? 0) - (a.recent ?? 0))
    .slice(0, 30)
    .forEach((e) => add(e.name));
  [...named, ...index.entities.filter((e) => e.kind === 'song')]
    .sort((a, b) => b.plays - a.plays)
    .forEach((e) => add(e.name));
  return out;
}

let cached: { db: Db; version: string; index: Promise<VoiceIndex> } | null = null;

/** The index for the current library (rebuilt after edits, and after plays for the hints). */
export function voiceIndex(db: Db): Promise<VoiceIndex> {
  const v = useLibraryVersion.getState();
  const library = `${v.library}:${v.plays}`;
  if (!cached || cached.db !== db || cached.version !== library) {
    const index = loadEntities(db).then((rows) => new VoiceIndex(rows));
    cached = { db, version: library, index };
    index.catch(() => {
      if (cached?.index === index) cached = null;
    });
  }
  return cached.index;
}
