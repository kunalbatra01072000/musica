import { Directory, File, Paths } from 'expo-file-system';

/** Library files live under the documents dir; the DB stores paths relative to it. */
export const MUSIC = 'music';
export const ARTWORK = 'artwork';
export const STAGING = 'staging';

export function ensureDirs(): void {
  for (const d of [new Directory(Paths.document, MUSIC), new Directory(Paths.document, ARTWORK), stagingDir()]) {
    d.create({ idempotent: true, intermediates: true });
  }
}

export const stagingDir = () => new Directory(Paths.cache, STAGING);

/** Resolves a stored relative path ("music/x.mp3") to a file:// URI. */
export function absUri(rel: string | null | undefined): string | undefined {
  if (!rel) return undefined;
  if (rel.includes('://')) return rel;
  return new File(Paths.document, rel).uri;
}

export const relPath = (dir: string, name: string) => `${dir}/${name}`;

export function uuid(): string {
  const b = new Uint8Array(16);
  for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function deleteQuietly(uriOrRel: string | null | undefined): void {
  const uri = absUri(uriOrRel);
  if (!uri) return;
  try {
    const f = new File(uri);
    if (f.exists) f.delete();
  } catch {
    // best effort
  }
}
