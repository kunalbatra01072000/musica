import type { SmartRules } from '../../playlists/rules';
import type { Db } from '../types';
import { countRules, getTracksByIds, queryRules, TRACK_SELECT, type TrackRow } from './library';

export interface PlaylistRow {
  id: number;
  name: string;
  type: 'manual' | 'smart';
  rules: string | null;
  artwork: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface PlaylistSummary extends PlaylistRow {
  trackCount: number;
  /** Up to 4 album artworks for a mosaic cover. */
  covers: string[];
}

export interface PlaylistEntry extends TrackRow {
  entryId: number;
}

const SELECT = `SELECT id, name, type, rules, artwork_path AS artwork, created_at AS createdAt, updated_at AS updatedAt FROM playlists`;

export async function listPlaylists(db: Db): Promise<PlaylistSummary[]> {
  const rows = await db.all<PlaylistRow>(`${SELECT} ORDER BY updated_at DESC`);
  const out: PlaylistSummary[] = [];
  for (const p of rows) {
    if (p.type === 'smart') {
      const rules = parseRules(p.rules);
      const tracks = rules ? await queryRules(db, { ...rules, limit: Math.min(rules.limit ?? 40, 40) }) : [];
      out.push({
        ...p,
        trackCount: rules ? await countRules(db, rules) : 0,
        covers: p.artwork ? [p.artwork] : uniqueCovers(tracks),
      });
    } else {
      const count = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM playlist_tracks WHERE playlist_id = ?', [p.id]);
      const covers = await db.all<{ a: string }>(
        `SELECT DISTINCT al.artwork_path AS a FROM playlist_tracks pt JOIN tracks t ON t.id = pt.track_id
         JOIN albums al ON al.id = t.album_id WHERE pt.playlist_id = ? AND al.artwork_path IS NOT NULL
         ORDER BY pt.position LIMIT 4`,
        [p.id],
      );
      out.push({ ...p, trackCount: count?.n ?? 0, covers: p.artwork ? [p.artwork] : covers.map((c) => c.a) });
    }
  }
  return out;
}

const uniqueCovers = (tracks: TrackRow[]) =>
  [...new Set(tracks.map((t) => t.artwork).filter((a): a is string => !!a))].slice(0, 4);

export const parseRules = (json: string | null): SmartRules | null => {
  if (!json) return null;
  try {
    return JSON.parse(json) as SmartRules;
  } catch {
    return null;
  }
};

export function getPlaylist(db: Db, id: number): Promise<PlaylistRow | null> {
  return db.get<PlaylistRow>(`${SELECT} WHERE id = ?`, [id]);
}

export async function createPlaylist(
  db: Db,
  name: string,
  type: 'manual' | 'smart',
  rules?: SmartRules,
): Promise<number> {
  const now = Date.now();
  const r = await db.run(
    'INSERT INTO playlists (name, type, rules, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    [name.trim() || 'Untitled', type, rules ? JSON.stringify(rules) : null, now, now],
  );
  return r.lastInsertRowId;
}

export async function updatePlaylist(
  db: Db,
  id: number,
  patch: { name?: string; rules?: SmartRules; artwork?: string | null },
): Promise<void> {
  const sets: string[] = ['updated_at = ?'];
  const params: (string | number | null)[] = [Date.now()];
  if (patch.name !== undefined) {
    sets.push('name = ?');
    params.push(patch.name.trim() || 'Untitled');
  }
  if (patch.rules !== undefined) {
    sets.push('rules = ?');
    params.push(JSON.stringify(patch.rules));
  }
  if (patch.artwork !== undefined) {
    sets.push('artwork_path = ?');
    params.push(patch.artwork);
  }
  await db.run(`UPDATE playlists SET ${sets.join(', ')} WHERE id = ?`, [...params, id]);
}

export async function deletePlaylist(db: Db, id: number): Promise<void> {
  await db.run('DELETE FROM playlists WHERE id = ?', [id]);
}

export function manualEntries(db: Db, playlistId: number): Promise<PlaylistEntry[]> {
  return db.all<PlaylistEntry>(
    `${TRACK_SELECT.replace('SELECT ', 'SELECT pt.id AS entryId, ')}
     JOIN playlist_tracks pt ON pt.track_id = t.id
     WHERE pt.playlist_id = ? ORDER BY pt.position, pt.id`,
    [playlistId],
  );
}

export async function playlistTracks(db: Db, p: PlaylistRow, seed = 0): Promise<TrackRow[]> {
  if (p.type === 'smart') {
    const rules = parseRules(p.rules);
    return rules ? queryRules(db, rules, seed) : [];
  }
  return manualEntries(db, p.id);
}

export async function addToPlaylist(db: Db, playlistId: number, trackIds: number[]): Promise<number> {
  if (!trackIds.length) return 0;
  return db.tx(async () => {
    const max = await db.get<{ m: number | null }>(
      'SELECT MAX(position) AS m FROM playlist_tracks WHERE playlist_id = ?',
      [playlistId],
    );
    let pos = (max?.m ?? 0) + 1;
    for (const id of trackIds) {
      await db.run('INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, ?)', [
        playlistId,
        id,
        pos++,
      ]);
    }
    await db.run('UPDATE playlists SET updated_at = ? WHERE id = ?', [Date.now(), playlistId]);
    return trackIds.length;
  });
}

export async function removeEntries(db: Db, playlistId: number, entryIds: number[]): Promise<void> {
  await db.tx(async () => {
    for (const e of entryIds)
      await db.run('DELETE FROM playlist_tracks WHERE id = ? AND playlist_id = ?', [e, playlistId]);
    await db.run('UPDATE playlists SET updated_at = ? WHERE id = ?', [Date.now(), playlistId]);
  });
}

/** Persists a new order for a manual playlist given its entry ids in order. */
export async function reorderEntries(db: Db, playlistId: number, orderedEntryIds: number[]): Promise<void> {
  await db.tx(async () => {
    let pos = 1;
    for (const e of orderedEntryIds)
      await db.run('UPDATE playlist_tracks SET position = ? WHERE id = ? AND playlist_id = ?', [pos++, e, playlistId]);
    await db.run('UPDATE playlists SET updated_at = ? WHERE id = ?', [Date.now(), playlistId]);
  });
}

/** Converts a smart playlist's current result into a new manual playlist. */
export async function snapshotSmart(db: Db, p: PlaylistRow, name: string): Promise<number> {
  const tracks = await playlistTracks(db, p);
  const id = await createPlaylist(db, name, 'manual');
  await addToPlaylist(db, id, tracks.map((t) => t.id));
  return id;
}

export { getTracksByIds };
