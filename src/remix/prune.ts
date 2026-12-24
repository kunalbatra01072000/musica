import { openDb } from '../db/client';
import { deleteTracks, onRemixesReplaced } from '../db/repos/library';
import { replacedRemixTracks } from '../db/repos/remix';
import { deleteQuietly } from '../lib/paths';
import { gcArtwork } from '../lib/maintenance';
import { refreshQueue } from '../player/engine';
import { bumpLibrary } from '../store/library';

/** Remix song → the remix that replaced it, so an open page of the old one can follow. */
export const replacedBy = new Map<number, number>();

// Album remixes an edit replaced (two albums merged): their files go too, and the queue follows.
onRemixesReplaced(({ ids, paths, by }) => {
  if (by !== null) for (const id of ids) replacedBy.set(id, by);
  paths.forEach(deleteQuietly);
  void openDb()
    .then(gcArtwork)
    .catch(() => {});
  bumpLibrary();
  void refreshQueue().catch(() => {});
});

/**
 * Deletes evolution and album remixes replaced by a newer one (one per artist / album), with
 * their files. Returns the deleted song ids.
 */
export async function pruneReplacedRemixes(newTrackId?: number): Promise<number[]> {
  const db = await openDb();
  const ids = await replacedRemixTracks(db);
  if (!ids.length) return ids;
  if (newTrackId !== undefined) for (const id of ids) replacedBy.set(id, newTrackId);
  const paths = await deleteTracks(db, ids);
  paths.forEach(deleteQuietly);
  await gcArtwork(db);
  bumpLibrary();
  await refreshQueue();
  return ids;
}
