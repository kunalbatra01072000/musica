import { Directory, File, Paths } from 'expo-file-system';

import { MUSIC, relPath } from '../lib/paths';
import type { FileEnv } from './health';

export const deviceFiles: FileEnv = {
  listMusic() {
    const dir = new Directory(Paths.document, MUSIC);
    if (!dir.exists) return [];
    const out: { path: string; size: number }[] = [];
    for (const e of dir.list()) if (e instanceof File) out.push({ path: relPath(MUSIC, e.name), size: e.size ?? 0 });
    return out;
  },
  exists(rel) {
    try {
      return new File(Paths.document, rel).exists;
    } catch {
      return false;
    }
  },
};
