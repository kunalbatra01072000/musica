import { Directory, File, Paths } from 'expo-file-system';
import { create } from 'zustand';

import { openDb } from '../db/client';
import { getSetting, setSetting } from '../db/repos/settings';
import { MusicaStudio } from '../native/studio';

/**
 * The vocal separation model: HT-Demucs FT vocals specialist (Meta, MIT), as ONNX with fp16
 * weights (StemSplitio/htdemucs-ft-vocals-onnx, pinned to a revision so it never changes).
 */
export const STUDIO_MODEL = {
  id: 'htdemucs-ft-vocals-fp16',
  file: 'htdemucs_ft_vocals_fp16.onnx',
  url: 'https://huggingface.co/StemSplitio/htdemucs-ft-vocals-onnx/resolve/2ef0d757d3e226d0da85fb8c71514f464fcabdd0/htdemucs_ft_vocals_fp16weights.onnx',
  bytes: 165_612_636,
  mb: 166,
};

const modelsDir = () => new Directory(Paths.document, 'models');
export const studioModelFile = () => new File(modelsDir(), STUDIO_MODEL.file);

export const studioAvailable = () => !!MusicaStudio;
export const studioModelInstalled = () => studioModelFile().exists;

export async function downloadStudioModel(
  onProgress?: (f: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  const dir = modelsDir();
  dir.create({ idempotent: true, intermediates: true });
  const part = new File(dir, `${STUDIO_MODEL.file}.part`);
  if (part.exists) part.delete();
  try {
    await File.downloadFileAsync(STUDIO_MODEL.url, part, {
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
  if (signal?.aborted) {
    if (part.exists) part.delete();
    throw new Error('Cancelled');
  }
  if ((part.size ?? 0) < STUDIO_MODEL.bytes * 0.99) {
    part.delete();
    throw new Error('The download was incomplete');
  }
  const dest = studioModelFile();
  if (dest.exists) dest.delete();
  part.moveSync(dest);
}

export function deleteStudioModel(): void {
  const f = studioModelFile();
  if (f.exists) f.delete();
}

interface StudioState {
  /** Studio mode: Sing buttons and My recordings appear. */
  enabled: boolean;
}

export const useStudio = create<StudioState>(() => ({ enabled: false }));

/** The singing model's download (0..1) while it runs, else null. */
export const useStudioDownload = create<{ progress: number | null }>(() => ({ progress: null }));

export async function loadStudioSettings(): Promise<void> {
  const enabled = await getSetting(await openDb(), 'studio.enabled', false);
  useStudio.setState({ enabled: enabled && studioAvailable() });
}

export async function setStudioMode(on: boolean): Promise<void> {
  useStudio.setState({ enabled: on });
  await setSetting(await openDb(), 'studio.enabled', on);
}

/** Levels last used when singing, so the next song starts the same way. */
export interface SingPrefs {
  music: number;
  guide: number;
  voice: number;
  echo: number;
  reverb: number;
  monitor: boolean;
}

export const DEFAULT_SING_PREFS: SingPrefs = {
  music: 1,
  guide: 0.15,
  voice: 0.8,
  echo: 0,
  reverb: 0.3,
  monitor: true,
};

export async function loadSingPrefs(): Promise<SingPrefs> {
  return {
    ...DEFAULT_SING_PREFS,
    ...(await getSetting(await openDb(), 'studio.prefs', DEFAULT_SING_PREFS)),
  };
}

export async function saveSingPrefs(p: SingPrefs): Promise<void> {
  await setSetting(await openDb(), 'studio.prefs', p);
}
