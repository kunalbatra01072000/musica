import { openDb } from '../db/client';
import { setAlbumArtwork, singlesMissingArtwork } from '../db/repos/library';
import { getSetting, setSetting } from '../db/repos/settings';
import { openSource, storeArtwork } from '../lib/device';
import { absUri } from '../lib/paths';
import { bumpLibrary } from '../store/library';
import { formatFromName, readTags } from '../tags';

const TRIED = 'singles.artworkTried';

/**
 * Singles without a cover (songs that used to share "Unknown Album" and its one cover) get the
 * picture embedded in their own file. Each single is tried once. Returns how many got a cover.
 */
export async function recoverSinglesArtwork(): Promise<number> {
  const db = await openDb();
  const tried = new Set(await getSetting<number[]>(db, TRIED, []));
  const todo = (await singlesMissingArtwork(db)).filter((s) => !tried.has(s.albumId));
  let found = 0;
  for (const s of todo) {
    tried.add(s.albumId);
    if (await coverFromFile(s.albumId, s.filePath)) found++;
  }
  if (todo.length) await setSetting(db, TRIED, [...tried]);
  if (found) bumpLibrary();
  return found;
}

/** Gives a single the picture embedded in its song's file. Returns false when there is none. */
export async function coverFromFile(albumId: number, filePath: string): Promise<boolean> {
  try {
    const src = openSource(absUri(filePath)!);
    let picture;
    try {
      picture = (await readTags(src, formatFromName(filePath))).tags.picture;
    } finally {
      src.close();
    }
    if (!picture) return false;
    const art = await storeArtwork({ data: picture.data, mime: picture.mime });
    await setAlbumArtwork(await openDb(), albumId, art.path, art.palette, true);
    return true;
  } catch {
    // A missing or unreadable file keeps the placeholder cover.
    return false;
  }
}
