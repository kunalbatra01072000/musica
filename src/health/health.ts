import type { Db } from '../db/types';
import {
  type AlbumRow,
  cleanupOrphans,
  normKey,
  TRACK_SELECT,
  type TrackRow,
  UNKNOWN_ALBUM,
  UNKNOWN_ARTIST,
} from '../db/repos/library';

export type CheckKey = 'duplicates' | 'artwork' | 'tags' | 'files' | 'lyrics' | 'genres' | 'orphans';

/** Files on disk, injected so checks are testable. Paths are relative ("music/x.mp3"). */
export interface FileEnv {
  listMusic(): { path: string; size: number }[];
  exists(rel: string): boolean;
}

/** Title used to spot the same song imported twice (ignores case, punctuation and "feat." credits). */
export function dupKey(title: string, artist: string | null): string {
  const t = normKey(title)
    .replace(/\s*[([](feat|ft)\.?[^)\]]*[)\]]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return `${t}\u0001${normKey(artist ?? '')}`;
}

const FORMAT_RANK: Record<string, number> = { flac: 4, wav: 3, m4a: 2, aac: 1, mp3: 1 };

/** Best copy first: lossless, then bitrate, then most played, then oldest. */
export function rankCopies(tracks: TrackRow[]): TrackRow[] {
  return [...tracks].sort(
    (a, b) =>
      (FORMAT_RANK[b.format] ?? 0) - (FORMAT_RANK[a.format] ?? 0) ||
      (b.bitrate ?? 0) - (a.bitrate ?? 0) ||
      b.playCount - a.playCount ||
      a.addedAt - b.addedAt,
  );
}

export interface DuplicateGroup {
  key: string;
  /** Ranked: the first one is kept by "Keep best". */
  tracks: TrackRow[];
}

/** Same title + artist with durations within 3 seconds. */
export async function findDuplicates(db: Db): Promise<DuplicateGroup[]> {
  const rows = await db.all<TrackRow>(`${TRACK_SELECT} ORDER BY t.id`);
  const byKey = new Map<string, TrackRow[]>();
  for (const r of rows) {
    const k = dupKey(r.title, r.artist);
    const list = byKey.get(k);
    if (list) list.push(r);
    else byKey.set(k, [r]);
  }
  const groups: DuplicateGroup[] = [];
  for (const [key, list] of byKey) {
    if (list.length < 2) continue;
    // Split by duration so a live version or a remix of the same name isn't flagged.
    const sorted = [...list].sort((a, b) => a.duration - b.duration);
    let cluster: TrackRow[] = [sorted[0]!];
    const flush = () => {
      if (cluster.length > 1) groups.push({ key: `${key}\u0002${cluster[0]!.id}`, tracks: rankCopies(cluster) });
    };
    for (const t of sorted.slice(1)) {
      const prev = cluster[cluster.length - 1]!;
      if (Math.abs(t.duration - prev.duration) <= 3 || !t.duration || !prev.duration) cluster.push(t);
      else {
        flush();
        cluster = [t];
      }
    }
    flush();
  }
  return groups.sort((a, b) => a.tracks[0]!.title.localeCompare(b.tracks[0]!.title));
}

export function albumsWithoutArtwork(db: Db): Promise<AlbumRow[]> {
  return db.all<AlbumRow>(
    `SELECT al.id, al.title, aa.name AS albumArtist, al.album_artist_id AS albumArtistId, al.year,
       al.artwork_path AS artwork, al.palette, al.added_at AS addedAt,
       COUNT(t.id) AS trackCount, COALESCE(SUM(t.duration), 0) AS duration
     FROM albums al JOIN tracks t ON t.album_id = al.id LEFT JOIN artists aa ON aa.id = al.album_artist_id
     WHERE al.artwork_path IS NULL GROUP BY al.id ORDER BY al.title COLLATE NOCASE`,
  );
}

/** Tracks with an unknown artist or album. */
export function untaggedTracks(db: Db): Promise<TrackRow[]> {
  return db.all<TrackRow>(
    `${TRACK_SELECT} WHERE ar.name IS NULL OR ar.name = ? OR al.title IS NULL OR al.title = ?
     ORDER BY t.title COLLATE NOCASE`,
    [UNKNOWN_ARTIST, UNKNOWN_ALBUM],
  );
}

export function tracksWithoutLyrics(db: Db): Promise<TrackRow[]> {
  return db.all<TrackRow>(
    `${TRACK_SELECT} WHERE t.id NOT IN (SELECT DISTINCT track_id FROM lyrics)
     ORDER BY ar.name COLLATE NOCASE, al.title COLLATE NOCASE, t.disc_no, t.track_no`,
  );
}

/** Songs without a genre (not ones whose genres you cleared on purpose). */
export function tracksWithoutGenre(db: Db): Promise<TrackRow[]> {
  return db.all<TrackRow>(
    `${TRACK_SELECT} WHERE t.id NOT IN (SELECT DISTINCT track_id FROM track_genres) AND t.genres_user = 0
     ORDER BY ar.name COLLATE NOCASE, al.title COLLATE NOCASE, t.disc_no, t.track_no`,
  );
}

/** Library entries whose audio file is gone. */
export async function missingFiles(db: Db, env: FileEnv): Promise<TrackRow[]> {
  const rows = await db.all<TrackRow>(`${TRACK_SELECT} ORDER BY t.title COLLATE NOCASE`);
  return rows.filter((r) => !env.exists(r.filePath));
}

/** Audio files in app storage that no track points to (left over from interrupted imports). */
export async function orphanFiles(db: Db, env: FileEnv): Promise<{ path: string; size: number }[]> {
  const used = new Set(
    (await db.all<{ p: string }>('SELECT file_path AS p FROM tracks')).map((r) => r.p),
  );
  return env.listMusic().filter((f) => !used.has(f.path));
}

export interface HealthSummary {
  duplicates: number;
  /** Extra copies that "Keep best" would remove. */
  duplicateExtras: number;
  artwork: number;
  tags: number;
  files: number;
  lyrics: number;
  genres: number;
  orphans: number;
  orphanBytes: number;
  tracks: number;
}

export async function summarize(db: Db, env: FileEnv): Promise<HealthSummary> {
  const [dups, art, tags, files, lyrics, genres, orphans, total] = await Promise.all([
    findDuplicates(db),
    albumsWithoutArtwork(db),
    untaggedTracks(db),
    missingFiles(db, env),
    db.get<{ n: number }>('SELECT COUNT(*) AS n FROM tracks WHERE id NOT IN (SELECT DISTINCT track_id FROM lyrics)'),
    db.get<{ n: number }>('SELECT COUNT(*) AS n FROM tracks WHERE genres_user = 0 AND id NOT IN (SELECT DISTINCT track_id FROM track_genres)'),
    orphanFiles(db, env),
    db.get<{ n: number }>('SELECT COUNT(*) AS n FROM tracks'),
  ]);
  return {
    duplicates: dups.length,
    duplicateExtras: dups.reduce((n, g) => n + g.tracks.length - 1, 0),
    artwork: art.length,
    tags: tags.length,
    files: files.length,
    lyrics: lyrics?.n ?? 0,
    genres: genres?.n ?? 0,
    orphans: orphans.length,
    orphanBytes: orphans.reduce((n, f) => n + f.size, 0),
    tracks: total?.n ?? 0,
  };
}

/** 0–100: share of tracks without problems that need fixing (lyrics/genres are optional extras). */
export function healthScore(s: HealthSummary): number {
  if (!s.tracks) return 100;
  const problems = s.duplicateExtras + s.tags + s.files + Math.min(s.tracks, s.artwork);
  return Math.max(0, Math.round(100 - (problems / s.tracks) * 100));
}

/**
 * Folds duplicate copies into `keepId` before they are deleted: play history, loves, playlist
 * entries and lyrics move to the kept copy. Returns the file paths of the removed copies.
 */
export async function mergeDuplicates(db: Db, keepId: number, dropIds: number[]): Promise<string[]> {
  const drops = dropIds.filter((id) => id !== keepId);
  if (!drops.length) return [];
  const marks = drops.map(() => '?').join(',');
  const paths = (
    await db.all<{ p: string }>(`SELECT file_path AS p FROM tracks WHERE id IN (${marks})`, drops)
  ).map((r) => r.p);
  await db.tx(async () => {
    const agg = await db.get<{ plays: number; fav: number; last: number | null; rating: number }>(
      `SELECT SUM(play_count) AS plays, MAX(favorite) AS fav, MAX(last_played_at) AS last, MAX(rating) AS rating
       FROM tracks WHERE id IN (${marks}, ?)`,
      [...drops, keepId],
    );
    await db.run(`UPDATE play_events SET track_id = ? WHERE track_id IN (${marks})`, [keepId, ...drops]);
    await db.run(`UPDATE playlist_tracks SET track_id = ? WHERE track_id IN (${marks})`, [keepId, ...drops]);
    // Lyrics from a dropped copy fill in sources the kept copy doesn't have.
    await db.run(
      `INSERT OR IGNORE INTO lyrics (track_id, source, synced, content)
       SELECT ?, source, synced, content FROM lyrics WHERE track_id IN (${marks})`,
      [keepId, ...drops],
    );
    // A song cover set on a dropped copy moves over if the kept copy has none.
    await db.run(
      `UPDATE tracks SET (artwork_path, palette) = (
         SELECT artwork_path, palette FROM tracks WHERE id IN (${marks}) AND artwork_path IS NOT NULL LIMIT 1)
       WHERE id = ? AND artwork_path IS NULL
         AND EXISTS (SELECT 1 FROM tracks WHERE id IN (${marks}) AND artwork_path IS NOT NULL)`,
      [...drops, keepId, ...drops],
    );
    await db.run('UPDATE tracks SET play_count = ?, favorite = ?, last_played_at = ?, rating = ? WHERE id = ?', [
      agg?.plays ?? 0,
      agg?.fav ?? 0,
      agg?.last ?? null,
      agg?.rating ?? 0,
      keepId,
    ]);
    await db.run(`DELETE FROM tracks WHERE id IN (${marks})`, drops);
    await cleanupOrphans(db);
  });
  return paths;
}
