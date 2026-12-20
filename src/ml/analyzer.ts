import { Asset } from 'expo-asset';
import { File, Paths } from 'expo-file-system';
import { type TurboModule, TurboModuleRegistry } from 'react-native';
import type { TfliteModel } from 'react-native-fast-tflite';

import type { AnalysisResult } from '../db/repos/analysis';
import type { TrackRow } from '../db/repos/library';
import { absUri } from '../lib/paths';
import { MusicaMedia } from '../native/media';
import { encode, EMB_IN, project } from './embedding';
import { type GenreSuggestion, suggestGenres, topStyles } from './genres';
import { melSpectrogram, N_MELS, PATCH, patches, SR } from './mel';
import { moodAccumulator, type MoodHeads, type MoodScores, parseMoodHeads } from './mood';

const N_STYLES = 400;
/** Where in the song to listen (fractions of its length) and for how long. */
const SPOTS = [0.2, 0.4, 0.6, 0.8];
const SEGMENT_SECONDS = 6;

/** The model itself couldn't be loaded: stop the queue instead of marking tracks as failed. */
export class ModelUnavailableError extends Error {}

/**
 * True when Nitro (which react-native-fast-tflite is built on) is installed in this JS runtime.
 * Checked before requiring the library: an import-time throw is fatal in release builds even
 * inside try/catch, so a broken native setup must disable analysis instead of crashing the app.
 * Mirrors Nitro's own install step, which then reuses the installed proxy.
 */
function nitroReady(): boolean {
  const g = globalThis as { NitroModulesProxy?: unknown };
  if (g.NitroModulesProxy != null) return true;
  try {
    const nitro = TurboModuleRegistry.get<{ install(): string | null | undefined } & TurboModule>('NitroModules');
    return !!nitro && nitro.install() == null && g.NitroModulesProxy != null;
  } catch {
    return false;
  }
}

let model: Promise<TfliteModel> | null = null;
function getModel(): Promise<TfliteModel> {
  if (!model) {
    model = (async () => {
      if (!nitroReady()) throw new Error('On-device analysis isn’t available in this build');
      // Required lazily: the library creates native objects as soon as it is imported.
      /* eslint-disable @typescript-eslint/no-require-imports */
      const { loadTensorflowModel } =
        require('react-native-fast-tflite') as typeof import('react-native-fast-tflite');
      // Release builds embed assets as Android resources, which fast-tflite can't open:
      // expo-asset copies it to a file:// path first.
      const asset = await Asset.fromModule(require('../../assets/models/discogs-effnet.tflite')).downloadAsync();
      /* eslint-enable @typescript-eslint/no-require-imports */
      if (!asset.localUri) throw new Error('model asset missing');
      return loadTensorflowModel({ url: asset.localUri }, []);
    })().catch((e: unknown) => {
      model = null;
      throw new ModelUnavailableError(String((e as Error)?.message ?? e));
    });
  }
  return model;
}

let moodHeads: Promise<MoodHeads | null> | null = null;
/** The mood classifiers; null (moods are skipped) if they can't be loaded. */
function getMoodHeads(): Promise<MoodHeads | null> {
  if (!moodHeads) {
    moodHeads = (async () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const asset = await Asset.fromModule(require('../../assets/models/mood-heads.bin')).downloadAsync();
      if (!asset.localUri) throw new Error('mood model asset missing');
      const bytes = await new File(asset.localUri).bytes();
      return parseMoodHeads(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    })().catch((e: unknown) => {
      console.warn('Mood model unavailable', e);
      return null;
    });
  }
  return moodHeads;
}

export const analysisAvailable = () => !!MusicaMedia;

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Picks the output buffers by size: 400 style activations and a 1280-d embedding. */
function splitOutputs(outputs: ArrayBuffer[]): { acts: Float32Array; emb: Float32Array } {
  const views = outputs.map((b) => new Float32Array(b));
  const acts = views.find((v) => v.length === N_STYLES);
  const emb = views.find((v) => v.length === EMB_IN);
  if (!acts || !emb) throw new Error(`Unexpected model outputs: ${views.map((v) => v.length).join(', ')}`);
  return { acts, emb };
}

async function readFloats(uri: string): Promise<Float32Array> {
  const bytes = await new File(uri).bytes();
  // Copy into an aligned buffer: the file view's offset isn't guaranteed to be a multiple of 4.
  const aligned = new Uint8Array(bytes.length - (bytes.length % 4));
  aligned.set(bytes.subarray(0, aligned.length));
  return new Float32Array(aligned.buffer);
}

/**
 * Listens to a few short spots of a track and returns its style activations (averaged over all
 * 128-frame patches) plus a compact embedding for "sounds like" radio.
 */
export async function analyzeTrack(
  t: Pick<TrackRow, 'filePath' | 'duration'>,
): Promise<AnalysisResult & { suggestions: GenreSuggestion[]; mood: MoodScores | null }> {
  const media = MusicaMedia;
  if (!media) throw new Error('Analysis needs the latest app build');
  const net = await getModel();
  const heads = await getMoodHeads();
  const mood = heads ? moodAccumulator(heads) : null;
  const uri = absUri(t.filePath)!;
  const tmp = new File(Paths.cache, 'analysis.f32');
  const acts = new Float64Array(N_STYLES);
  const emb = new Float64Array(EMB_IN);
  let count = 0;
  const starts =
    t.duration > SEGMENT_SECONDS * 2
      ? SPOTS.map((f) => Math.max(0, Math.min(t.duration - SEGMENT_SECONDS, t.duration * f)))
      : [0];
  try {
    for (const start of starts) {
      const n = await media.decodePcm(uri, tmp.uri, start, SEGMENT_SECONDS, 'f32');
      if (n < SR) continue;
      const mel = melSpectrogram(await readFloats(tmp.uri));
      for (const patch of patches(mel)) {
        if (patch.length !== PATCH * N_MELS) continue;
        const out = splitOutputs(await net.run([patch.buffer as ArrayBuffer]));
        for (let i = 0; i < N_STYLES; i++) acts[i] = acts[i]! + out.acts[i]!;
        for (let i = 0; i < EMB_IN; i++) emb[i] = emb[i]! + out.emb[i]!;
        mood?.add(out.emb);
        count++;
        await tick();
      }
    }
  } finally {
    if (tmp.exists) tmp.delete();
  }
  if (!count) throw new Error('No audio to analyse');
  const meanActs = Float32Array.from(acts, (x) => x / count);
  const meanEmb = Float32Array.from(emb, (x) => x / count);
  return {
    embedding: encode(project(meanEmb)),
    styles: topStyles(meanActs, 10),
    suggestions: suggestGenres(meanActs),
    mood: mood?.result() ?? null,
  };
}
