import { openDb } from '../db/client';
import { deleteTracks, type TrackRow } from '../db/repos/library';
import { useImport } from '../import/queue';
import { gcArtwork } from '../lib/maintenance';
import { deleteQuietly } from '../lib/paths';
import { fetchLyricsFor, ensureOnline, runBulk } from '../online/apply';
import { refreshQueue } from '../player/engine';
import { bumpLibrary } from '../store/library';
import { toast } from '../store/toast';
import { plural } from '../ui/primitives';
import { confirm } from '../ui/sheets';
import { deviceFiles } from './device';
import { type DuplicateGroup, mergeDuplicates, orphanFiles } from './health';

const fmtMb = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);

async function afterDelete(paths: string[]) {
  paths.forEach(deleteQuietly);
  const db = await openDb();
  await gcArtwork(db);
  bumpLibrary();
  await refreshQueue();
}

/** Keeps the best copy of each group (merging history into it) and deletes the rest. */
export function keepBest(groups: DuplicateGroup[], onDone?: () => void) {
  const extras = groups.reduce((n, g) => n + g.tracks.length - 1, 0);
  if (!extras) return;
  confirm({
    title:
      groups.length > 1
        ? `Remove ${extras} extra ${extras === 1 ? 'copy' : 'copies'}?`
        : 'Keep the best copy?',
    message: 'Keeps the highest-quality copy. Plays, loves, playlists and lyrics move over to it.',
    confirm: `Remove ${extras}`,
    destructive: true,
    onConfirm: async () => {
      const db = await openDb();
      const paths: string[] = [];
      for (const g of groups) {
        const [keep, ...rest] = g.tracks;
        if (keep) paths.push(...(await mergeDuplicates(db, keep.id, rest.map((t) => t.id))));
      }
      await afterDelete(paths);
      toast(`Removed ${plural(extras, 'duplicate')}`, 'checkmark-circle');
      onDone?.();
    },
  });
}

export function removeMissing(tracks: TrackRow[], onDone?: () => void) {
  if (!tracks.length) return;
  confirm({
    title: `Remove ${plural(tracks.length, 'song')}?`,
    message: 'Their files are gone, so they can’t play. This only cleans up the library.',
    confirm: 'Remove',
    destructive: true,
    onConfirm: async () => {
      const paths = await deleteTracks(await openDb(), tracks.map((t) => t.id));
      await afterDelete(paths);
      toast(`Removed ${plural(tracks.length, 'song')}`, 'checkmark-circle');
      onDone?.();
    },
  });
}

export async function freeOrphans(onDone?: () => void) {
  if (useImport.getState().running) {
    toast('Wait for the import to finish', 'hourglass');
    return;
  }
  const files = await orphanFiles(await openDb(), deviceFiles);
  if (!files.length) return;
  const bytes = files.reduce((n, f) => n + f.size, 0);
  confirm({
    title: `Free up ${fmtMb(bytes)}?`,
    message: `${plural(files.length, 'file')} in musica’s storage aren’t in your library.`,
    confirm: 'Delete files',
    destructive: true,
    onConfirm: () => {
      files.forEach((f) => deleteQuietly(f.path));
      toast(`Freed ${fmtMb(bytes)}`, 'checkmark-circle');
      onDone?.();
    },
  });
}

/** Looks up lyrics for many tracks on LRCLIB (about one request per second). */
export async function findLyricsBulk(tracks: TrackRow[]) {
  if (!tracks.length || !(await ensureOnline())) return;
  let synced = 0;
  const res = await runBulk(
    'Finding lyrics',
    tracks,
    async (t) => {
      const r = await fetchLyricsFor(t);
      if (r === 'synced') synced++;
      return r === 'synced' || r === 'plain';
    },
    { delayMs: 400, icon: 'document-text' },
  );
  if (res.done)
    toast(
      res.ok
        ? `Found lyrics for ${res.ok} of ${res.done}${synced ? ` · ${synced} synced` : ''}`
        : 'No lyrics found',
      res.ok ? 'document-text' : 'help-circle',
    );
}

export { fmtMb };
