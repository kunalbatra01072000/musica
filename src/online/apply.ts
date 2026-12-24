import { File } from 'expo-file-system';

import { openDb } from '../db/client';
import { setAlbumArtwork } from '../db/repos/library';
import { storeArtwork } from '../lib/device';
import { gcArtwork } from '../lib/maintenance';
import { deleteQuietly, stagingDir, uuid } from '../lib/paths';
import { refreshQueue } from '../player/engine';
import { bumpLibrary, bumpLibrarySoon } from '../store/library';
import { toast, useToast } from '../store/toast';
import { confirm } from '../ui/sheets';
import type { ArtCandidate } from './artwork';
import { loadOnline, setOnline, sleep, USER_AGENT } from './settings';

/** Downloads a cover and stores it as the album's artwork (the original stays for "Reset"). */
export async function applyArtwork(albumId: number, c: ArtCandidate): Promise<void> {
  const dest = new File(stagingDir(), `${uuid()}.img`);
  dest.parentDirectory.create({ idempotent: true, intermediates: true });
  try {
    await File.downloadFileAsync(c.url, dest, {
      headers: { 'User-Agent': USER_AGENT },
      idempotent: true,
    });
    const art = await storeArtwork({ uri: dest.uri });
    const db = await openDb();
    await setAlbumArtwork(db, albumId, art.path, art.palette);
    void gcArtwork(db);
  } finally {
    deleteQuietly(dest.uri);
  }
}

/** Asks for internet permission if lookups are off. Resolves true when allowed. */
/**
 * True when internet lookups are on. Otherwise asks to turn them on in a sheet, which (unlike a
 * toast) also shows inside editors presented as iOS modals. Stays pending if the user declines.
 */
export async function ensureOnline(): Promise<boolean> {
  if (await loadOnline()) return true;
  return new Promise((resolve) =>
    confirm({
      title: 'Look this up online?',
      message:
        'Internet lookups are off. Turn them on to find album covers, release years, genres and moods (iTunes, MusicBrainz, ReccoBeats). Only song, album and artist names are sent, never your music. You can turn this off in Settings.',
      confirm: 'Turn on',
      onConfirm: () => void setOnline(true).then(() => resolve(true)),
    }),
  );
}

let cancelled = false;
let running = false;
export const cancelBulk = () => {
  cancelled = true;
};
export const bulkRunning = () => running;

/**
 * Runs `work` over items one at a time (polite to free services), with a progress toast that
 * can be cancelled. Returns how many items succeeded.
 */
export async function runBulk<T>(
  label: string,
  items: T[],
  work: (item: T) => Promise<boolean>,
  opts: { delayMs?: number; icon?: string } = {},
): Promise<{ done: number; ok: number; cancelled: boolean }> {
  if (running) {
    toast('Another lookup is already running', 'hourglass');
    return { done: 0, ok: 0, cancelled: true };
  }
  running = true;
  cancelled = false;
  const t = useToast.getState();
  const id = t.show({
    message: `${label}…`,
    icon: opts.icon ?? 'cloud-download',
    progress: 0,
    sticky: true,
    action: { label: 'Stop', onPress: cancelBulk },
  });
  let ok = 0;
  let done = 0;
  try {
    for (const item of items) {
      if (cancelled) break;
      try {
        if (await work(item)) ok++;
      } catch {
        // one failure shouldn't stop the batch
      }
      done++;
      useToast
        .getState()
        .update(id, {
          progress: done / items.length,
          message: `${label} · ${done}/${items.length}`,
        });
      if (done % 5 === 0) bumpLibrarySoon();
      if (opts.delayMs) await sleep(opts.delayMs);
    }
  } finally {
    running = false;
    useToast.getState().hide(id);
    bumpLibrary();
    void refreshQueue();
  }
  return { done, ok, cancelled };
}
