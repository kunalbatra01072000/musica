import { Directory, File, Paths } from 'expo-file-system';

import type { Db } from '../db/types';
import { ARTWORK, relPath, stagingDir } from './paths';

/** Deletes artwork files no longer referenced by any album (current or original), song, artist or playlist. */
export async function gcArtwork(db: Db): Promise<number> {
  const rows = await db.all<{ a: string | null; o: string | null }>(
    `SELECT artwork_path AS a, original_meta AS o FROM albums
     UNION ALL SELECT artwork_path AS a, NULL AS o FROM tracks WHERE artwork_path IS NOT NULL
     UNION ALL SELECT artwork_path AS a, NULL AS o FROM artists WHERE artwork_path IS NOT NULL
     UNION ALL SELECT artwork_path AS a, NULL AS o FROM playlists
     UNION ALL SELECT artwork_path AS a, NULL AS o FROM recordings WHERE artwork_path IS NOT NULL`,
  );
  const used = new Set<string>();
  for (const r of rows) {
    if (r.a) used.add(r.a);
    if (r.o) {
      try {
        const art = (JSON.parse(r.o) as { artwork?: string | null }).artwork;
        if (art) used.add(art);
      } catch {
        // ignore malformed meta
      }
    }
  }
  const dir = new Directory(Paths.document, ARTWORK);
  if (!dir.exists) return 0;
  let removed = 0;
  for (const e of dir.list()) {
    if (e instanceof File && !used.has(relPath(ARTWORK, e.name))) {
      e.delete();
      removed++;
    }
  }
  return removed;
}

export function clearStaging(): void {
  const d = stagingDir();
  try {
    if (d.exists) d.delete();
    d.create({ idempotent: true, intermediates: true });
  } catch {
    // best effort
  }
}
