import { File, FileMode, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';

import type { ByteSource } from './bytes';
import { extractPalette, type Palette } from './color';
import { ARTWORK, deleteQuietly, relPath, stagingDir, uuid } from './paths';
import { decodePng } from './png';

/** Wraps an expo-file-system FileHandle as a ByteSource; reads are serialized. */
export function openSource(uri: string): ByteSource & { close(): void } {
  const handle = new File(uri).open(FileMode.ReadOnly);
  const size = handle.size ?? 0;
  let chain: Promise<unknown> = Promise.resolve();
  return {
    size,
    read(offset, length) {
      const next = chain.then(async () => {
        if (offset >= size || length <= 0) return new Uint8Array(0);
        handle.offset = offset;
        return handle.readBytes(Math.min(length, size - offset));
      });
      chain = next.catch(() => undefined);
      return next;
    },
    close: () => handle.close(),
  };
}

/** Computes base/accent colors from artwork via a tiny PNG thumbnail. */
export async function paletteFor(uri: string): Promise<Palette | null> {
  try {
    const ref = await ImageManipulator.manipulate(uri, { maxWidth: 64, maxHeight: 64 })
      .resize({ width: 12, height: 12 })
      .renderAsync();
    const saved = await ref.saveAsync({ format: SaveFormat.PNG });
    const file = new File(saved.uri);
    const palette = extractPalette(decodePng(await file.bytes()));
    deleteQuietly(saved.uri);
    return palette;
  } catch {
    return null;
  }
}

/**
 * Stores artwork bytes (or an image file) as a normalized ≤1000px JPEG under documents/artwork.
 * Returns the relative path and palette.
 */
export async function storeArtwork(
  input: { data: Uint8Array; mime: string } | { uri: string },
): Promise<{ path: string; palette: Palette | null }> {
  let srcUri: string;
  let temp: string | undefined;
  if ('data' in input) {
    const ext = input.mime.includes('png') ? 'png' : 'jpg';
    const f = new File(stagingDir(), `${uuid()}.${ext}`);
    f.create({ intermediates: true, overwrite: true });
    await f.write(input.data);
    srcUri = f.uri;
    temp = f.uri;
  } else srcUri = input.uri;

  try {
    const ref = await ImageManipulator.manipulate(srcUri, { maxWidth: 1000, maxHeight: 1000 }).renderAsync();
    const saved = await ref.saveAsync({ format: SaveFormat.JPEG, compress: 0.88 });
    const name = `${uuid()}.jpg`;
    const dest = new File(Paths.document, ARTWORK, name);
    new File(saved.uri).moveSync(dest);
    const palette = await paletteFor(dest.uri);
    return { path: relPath(ARTWORK, name), palette };
  } finally {
    if (temp) deleteQuietly(temp);
  }
}
