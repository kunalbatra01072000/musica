import { File, Paths } from 'expo-file-system';

import { openDb } from '../db/client';
import type { TrackRow } from '../db/repos/library';
import { getGuitarChart, type GuitarChart, saveGuitarChart } from '../db/repos/guitar';
import type { StudioAsset } from '../db/repos/studio';
import { absUri, uuid } from '../lib/paths';
import { MusicaMedia } from '../native/media';
import { MusicaStudio } from '../native/studio';
import { parseFeatures } from '../remix/analyze';
import { rhythmFor } from '../remix/job';
import { chordsOnBeats, keyPrior, templateProbs, viterbi } from './chords';
import { chordModelFile, chordModelInstalled } from './model';
import { accentProfile, suggestStrum } from './strum';

/** Bump when charts change, so they're worked out again. */
export const CHART_VERSION = 1;

async function readFloats(uri: string): Promise<Float32Array> {
  const bytes = await new File(uri).bytes();
  const aligned = new Uint8Array(bytes.length - (bytes.length % 4));
  aligned.set(bytes.subarray(0, aligned.length));
  return new Float32Array(aligned.buffer);
}

const tmp = (ext: string) => new File(Paths.cache, `guitar-${uuid()}.${ext}`);

/** Onset strength of the instrumental above the bass (strums, not kicks), per frame. */
async function strumOnsets(instrumental: string): Promise<{ onset: Float32Array; fps: number } | null> {
  const media = MusicaMedia;
  if (!media?.remixFeatures) return null;
  const pcm = tmp('f32');
  const feats = tmp('feat');
  try {
    await media.decodePcm(instrumental, pcm.uri, 0, 0, 'f32');
    await media.remixFeatures(pcm.uri, feats.uri);
    const bytes = await feats.bytes();
    const raw = parseFeatures(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    );
    const onset = new Float32Array(raw.n);
    for (let i = 0; i < raw.n; i++) onset[i] = Math.max(0, raw.flux[i]! - raw.low[i]!);
    return { onset, fps: raw.n / (raw.samples / 16000) };
  } catch {
    return null;
  } finally {
    for (const f of [pcm, feats]) if (f.exists) f.delete();
  }
}

/** The saved chart, if this song has an up-to-date one. */
export async function savedChart(trackId: number): Promise<GuitarChart | null> {
  return getGuitarChart(await openDb(), trackId, CHART_VERSION);
}

/**
 * Works out a song's chords (once; saved): the beat grid and key from the remix analysis, chords
 * from the instrumental (the chord model when installed, else basic templates), snapped to beats,
 * and a suggested strumming pattern.
 */
export async function makeChart(
  t: Pick<TrackRow, 'id' | 'filePath'>,
  asset: StudioAsset,
  onProgress?: (p: number) => void,
): Promise<GuitarChart> {
  const studio = MusicaStudio;
  if (!studio?.analyzeChords) throw new Error('Install the latest musica build to use Guitar mode');
  const db = await openDb();
  onProgress?.(0.02);
  const rhythm = await rhythmFor(db, t);
  onProgress?.(0.3);
  const instrumental = absUri(asset.instrumentalPath)!;
  const out = tmp('chords');
  const sub = studio.addListener('onChordsProgress', (e) => onProgress?.(0.3 + e.progress * 0.55));
  let r: { frames: number; classes: number; hop: number };
  let data: Float32Array;
  const model = chordModelInstalled();
  try {
    r = await studio.analyzeChords(instrumental, out.uri, model ? chordModelFile().uri : null);
    data = await readFloats(out.uri);
  } finally {
    sub.remove();
    if (out.exists) out.delete();
  }
  const probs = r.classes === 12 ? templateProbs(data, r.frames) : data;
  const path = viterbi(probs, r.frames, keyPrior(rhythm.key, rhythm.minor, rhythm.keyConfidence));
  const chords = chordsOnBeats(path, r.hop, rhythm.beats, rhythm.duration);
  onProgress?.(0.9);
  const onsets = await strumOnsets(instrumental);
  const strum = suggestStrum(
    onsets ? accentProfile(onsets.onset, onsets.fps, rhythm.bars) : null,
    rhythm.bpm,
    rhythm.steady,
  );
  const chart: GuitarChart = {
    source: r.classes === 12 ? 'template' : 'btc',
    duration: rhythm.duration,
    bpm: rhythm.bpm,
    steady: rhythm.steady,
    beats: rhythm.beats,
    bars: rhythm.bars,
    key: rhythm.key,
    minor: rhythm.minor,
    keyConfidence: rhythm.keyConfidence,
    chords,
    strum: { pattern: strum.pattern.id, confidence: strum.confidence, fromSong: strum.fromSong },
  };
  await saveGuitarChart(db, t.id, CHART_VERSION, chart);
  onProgress?.(1);
  return chart;
}
