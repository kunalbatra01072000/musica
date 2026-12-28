import { Directory, File, Paths } from 'expo-file-system';

import { MusicaStudio } from '../native/studio';

/**
 * The chord model: BTC (Park et al., ISMIR 2019; MIT), major/minor checkpoint, as ONNX with fp16
 * weights. Hosted as a release asset of musica's own repository (pinned tag, size checked).
 */
export const CHORD_MODEL = {
  id: 'btc-majmin-fp16-v1',
  file: 'btc-majmin-fp16.onnx',
  url: 'https://github.com/kunalbatra01072000/musica/releases/download/chords-btc-v1/btc-majmin-fp16.onnx',
  bytes: 7_413_562,
  sha256: '34d5ae6cefea2a03121d3ceb1f1f12356fe13f92b17edf0288eb46c877149a4c',
  mb: 7,
};

const modelsDir = () => new Directory(Paths.document, 'models');
export const chordModelFile = () => new File(modelsDir(), CHORD_MODEL.file);
export const chordModelInstalled = () => chordModelFile().exists;

/** This build can work out chords (Guitar mode). */
export const guitarAvailable = () => !!MusicaStudio?.analyzeChords;
/** The tuner needs the mic stream added with it. */
export const tunerAvailable = () => !!MusicaStudio?.startTuner;

export async function downloadChordModel(
  onProgress?: (f: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  const dir = modelsDir();
  dir.create({ idempotent: true, intermediates: true });
  const part = new File(dir, `${CHORD_MODEL.file}.part`);
  if (part.exists) part.delete();
  try {
    await File.downloadFileAsync(CHORD_MODEL.url, part, {
      idempotent: true,
      signal,
      onProgress: (p) => {
        if (p.totalBytes > 0) onProgress?.(p.bytesWritten / p.totalBytes);
      },
    });
  } catch (e) {
    if (part.exists) part.delete();
    throw e;
  }
  if ((part.size ?? 0) !== CHORD_MODEL.bytes) {
    part.delete();
    throw new Error('The download was incomplete');
  }
  // Only the exact pinned file is used.
  if ((await part.digest('SHA-256')).toLowerCase() !== CHORD_MODEL.sha256) {
    part.delete();
    throw new Error('The downloaded chord model didn’t check out. Try again');
  }
  const dest = chordModelFile();
  if (dest.exists) dest.delete();
  part.moveSync(dest);
}

export function deleteChordModel(): void {
  const f = chordModelFile();
  if (f.exists) f.delete();
}
