import { File, Paths } from 'expo-file-system';

import { MusicaMedia } from '../native/media';

const RATE = 16000;
/** Envelope hop: 5 ms. */
const HOP = 80;
const HOP_MS = (HOP / RATE) * 1000;
/** How much of the take to compare (s). */
const WINDOW = 40;
/** Delays searched: from a little early (reported too high) to well past the reported value. */
const MIN_LAG_MS = -100;
const MAX_LAG_MS = 800;

/** Onset strength every 5 ms: rises in (high-passed) energy, minus the local average. */
export function onsetEnvelope(x: Float32Array): Float32Array {
  const n = Math.floor((x.length - 1) / HOP);
  const energy = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let s = 0;
    const o = f * HOP;
    for (let i = 0; i < HOP; i++) {
      const d = x[o + i + 1]! - x[o + i]!;
      s += d * d;
    }
    energy[f] = Math.log(1e-6 + s / HOP);
  }
  const rise = new Float32Array(n);
  for (let f = 1; f < n; f++) rise[f] = Math.max(0, energy[f]! - energy[f - 1]!);
  const out = new Float32Array(n);
  const half = 25;
  let sum = 0;
  for (let f = 0; f < Math.min(n, half); f++) sum += rise[f]!;
  for (let f = 0; f < n; f++) {
    if (f + half < n) sum += rise[f + half]!;
    if (f - half - 1 >= 0) sum -= rise[f - half - 1]!;
    const count = Math.min(n - 1, f + half) - Math.max(0, f - half) + 1;
    out[f] = rise[f]! - sum / count;
  }
  return out;
}

/**
 * The delay (ms) at which `sig` best repeats `ref` (sig[t] ≈ ref[t − delay]), with the peak's
 * correlation and how far it stands out from the next best delays; null if there's too little.
 */
export function bestLag(
  ref: Float32Array,
  sig: Float32Array,
  minMs = MIN_LAG_MS,
  maxMs = MAX_LAG_MS,
): { ms: number; corr: number; ratio: number } | null {
  const lo = Math.round(minMs / HOP_MS);
  const hi = Math.round(maxMs / HOP_MS);
  const start = Math.max(0, -lo);
  const frames = Math.min(ref.length - start, sig.length - hi - start);
  if (frames < 400) return null;
  let ma = 0;
  for (let i = 0; i < frames; i++) ma += ref[start + i]!;
  ma /= frames;
  let va = 0;
  for (let i = 0; i < frames; i++) va += (ref[start + i]! - ma) ** 2;
  const scores: number[] = [];
  for (let L = lo; L <= hi; L++) {
    let mb = 0;
    for (let i = 0; i < frames; i++) mb += sig[start + i + L]!;
    mb /= frames;
    let cov = 0;
    let vb = 0;
    for (let i = 0; i < frames; i++) {
      const b = sig[start + i + L]! - mb;
      cov += (ref[start + i]! - ma) * b;
      vb += b * b;
    }
    scores.push(va && vb ? cov / Math.sqrt(va * vb) : 0);
  }
  let best = 0;
  for (let i = 1; i < scores.length; i++) if (scores[i]! > scores[best]!) best = i;
  // Compare with the best delay well away from the peak (neighbours of a peak are high too).
  let rival = 1e-3;
  for (let i = 0; i < scores.length; i++)
    if (Math.abs(i - best) > 8) rival = Math.max(rival, scores[i]!);
  return { ms: (lo + best) * HOP_MS, corr: scores[best]!, ratio: scores[best]! / rival };
}

async function readFloats(uri: string): Promise<Float32Array> {
  const bytes = await new File(uri).bytes();
  const aligned = new Uint8Array(bytes.length - (bytes.length % 4));
  aligned.set(bytes.subarray(0, aligned.length));
  return new Float32Array(aligned.buffer);
}

/**
 * How late a take sung over the phone speaker really is, measured from the song the mic picked up
 * (the voice travels the same speaker → ear → mic path). The delay iOS and Android report misses
 * some processing, which left the music doubled and the voice behind. Null when it can't tell.
 */
export async function measureTakeDelay(
  voiceUri: string,
  instrumentalUri: string,
  songStart: number,
): Promise<number | null> {
  const media = MusicaMedia;
  if (!media) return null;
  const voiceFile = new File(Paths.cache, 'align-voice.f32');
  const songFile = new File(Paths.cache, 'align-song.f32');
  try {
    const nv = await media.decodePcm(voiceUri, voiceFile.uri, 0, WINDOW, 'f32');
    const ns = await media.decodePcm(instrumentalUri, songFile.uri, songStart, WINDOW + 1, 'f32');
    if (nv < RATE * 5 || ns < RATE * 5) return null;
    const lag = bestLag(
      onsetEnvelope(await readFloats(songFile.uri)),
      onsetEnvelope(await readFloats(voiceFile.uri)),
    );
    return lag && lag.corr >= 0.08 && lag.ratio >= 1.6 ? lag.ms : null;
  } catch {
    return null;
  } finally {
    for (const f of [voiceFile, songFile]) {
      try {
        if (f.exists) f.delete();
      } catch {
        // Cache files; the OS clears them eventually.
      }
    }
  }
}
