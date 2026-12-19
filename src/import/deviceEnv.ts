import { File, Paths } from 'expo-file-system';

import { openDb } from '../db/client';
import { deleteQuietly, MUSIC, relPath, stagingDir, uuid } from '../lib/paths';
import { openSource, storeArtwork } from '../lib/device';
import type { ImportDestination } from './destination';
import type { ImportEnv, ImportItem } from './pipeline';

export interface DeviceImportItem extends ImportItem {
  /** Source is a temporary copy we own (picker cache, iOS Inbox) — move instead of copy. */
  temporary?: boolean;
  /** Album, artist or playlist the song should land in. */
  dest?: ImportDestination;
}

export async function deviceEnv(): Promise<ImportEnv> {
  const db = await openDb();
  return {
    db,
    async stage(item) {
      const it = item as DeviceImportItem;
      const ext = item.name.split('.').pop() ?? 'bin';
      const dest = new File(stagingDir(), `${uuid()}.${ext}`);
      const src = new File(item.uri);
      if (it.temporary) {
        try {
          src.moveSync(dest);
        } catch {
          await src.copy(dest);
        }
      } else await src.copy(dest);
      return { uri: dest.uri, size: dest.size ?? 0 };
    },
    hash: (uri) => new File(uri).digest('SHA-256'),
    open: async (uri) => openSource(uri),
    async commit(stagedUri, ext) {
      const name = `${uuid()}.${ext}`;
      new File(stagedUri).moveSync(new File(Paths.document, MUSIC, name));
      return relPath(MUSIC, name);
    },
    discard: (uri) => deleteQuietly(uri),
    saveArtwork: (data, mime) => storeArtwork({ data, mime }),
    now: () => Date.now(),
  };
}
