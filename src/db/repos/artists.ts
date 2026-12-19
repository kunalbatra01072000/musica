import type { Db } from '../types';

/** Names that contain a separator but are one artist. */
const ONE_ARTIST = [
  'Tyler, The Creator',
  'Earth, Wind & Fire',
  'Crosby, Stills, Nash & Young',
  'Crosby, Stills & Nash',
  'Emerson, Lake & Palmer',
  'Blood, Sweat & Tears',
  'Peter, Paul and Mary',
];

const FEAT = String.raw`(?:feat\.?|ft\.?|featuring)`;

/**
 * Splits an artist credit into artists: "A, B", "A; B", "A feat. B", "A (ft. B)".
 * "&", "and", "x" and "/" are kept (Simon & Garfunkel, AC/DC).
 */
export function splitArtists(credit: string | null | undefined): string[] {
  let s = (credit ?? '').trim();
  if (!s) return [];
  const kept: string[] = [];
  for (const name of ONE_ARTIST) {
    const re = new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    s = s.replace(re, (m) => `\u0000${kept.push(m) - 1}\u0000`);
  }
  s = s.replace(new RegExp(String.raw`\s*[(\[]\s*${FEAT}\s+([^)\]]*)[)\]]`, 'gi'), ', $1');
  const parts = s.split(new RegExp(String.raw`\s*[,;]\s*|\s+${FEAT}\s+`, 'i'));
  const out: string[] = [];
  const seen = new Set<string>();
  for (const p of parts) {
    const name = p.replace(/\u0000(\d+)\u0000/g, (_, i: string) => kept[Number(i)]!).trim();
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

/** Featured artists named in a title: "Song ft. A", "Song (feat. A & B)". */
export function featuredInTitle(title: string): string[] {
  const out: string[] = [];
  const re = new RegExp(String.raw`[\s(\[]${FEAT}\s+([^()\[\]]+?)\s*(?=[)\]]|[(\[]|$)`, 'gi');
  for (const m of title.matchAll(re)) out.push(...splitArtists(m[1]));
  return out;
}

const artistKey = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

async function artistIdFor(db: Db, name: string): Promise<number> {
  const key = artistKey(name);
  const found = await db.get<{ id: number }>('SELECT id FROM artists WHERE name_key = ?', [key]);
  if (found) return found.id;
  return (await db.run('INSERT INTO artists (name, name_key) VALUES (?, ?)', [name.trim(), key])).lastInsertRowId;
}

/** Re-links a track to each artist in its credit, plus artists featured in its title. */
export async function linkTrackArtists(db: Db, trackId: number): Promise<void> {
  const row = await db.get<{ title: string; credit: string | null }>(
    'SELECT t.title, ar.name AS credit FROM tracks t LEFT JOIN artists ar ON ar.id = t.artist_id WHERE t.id = ?',
    [trackId],
  );
  if (!row) return;
  const names = [...splitArtists(row.credit), ...featuredInTitle(row.title)];
  await db.run('DELETE FROM track_artists WHERE track_id = ?', [trackId]);
  const seen = new Set<number>();
  for (const name of names) {
    const id = await artistIdFor(db, name);
    if (seen.has(id)) continue;
    await db.run('INSERT INTO track_artists (track_id, artist_id, position) VALUES (?, ?, ?)', [
      trackId,
      id,
      seen.size,
    ]);
    seen.add(id);
  }
}

/** Links tracks that have no artist rows yet (after upgrading, or tracks added by older code). */
export async function linkMissingTrackArtists(db: Db): Promise<number> {
  const rows = await db.all<{ id: number }>(
    'SELECT id FROM tracks WHERE id NOT IN (SELECT track_id FROM track_artists)',
  );
  if (!rows.length) return 0;
  await db.tx(async () => {
    for (const r of rows) await linkTrackArtists(db, r.id);
  });
  return rows.length;
}

/** The artists a track credits, in order. */
export function trackArtists(db: Db, trackId: number): Promise<{ id: number; name: string }[]> {
  return db.all(
    `SELECT a.id, a.name FROM track_artists ta JOIN artists a ON a.id = ta.artist_id
     WHERE ta.track_id = ? ORDER BY ta.position`,
    [trackId],
  );
}
