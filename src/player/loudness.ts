/**
 * Volume levelling ("Even out volume"): how loud a song is, and how much to turn it down so songs
 * play at a similar level. Loudness follows ITU-R BS.1770 (K-weighting, 400 ms blocks, absolute
 * and relative gates), measured on the same few seconds of decoded audio the analysis uses.
 * The player can only lower its volume, so loud songs are matched down to the target and quiet
 * ones play as they are.
 */

export type LevelMode = 'off' | 'song' | 'album';

/** Where songs are levelled to (LUFS). Most streaming services aim around here. */
export const TARGET_LUFS = -14;
/** Never turn a song down by more than this (dB). */
export const MAX_CUT_DB = 12;

interface Biquad {
  b: [number, number, number];
  a: [number, number];
}

/** BS.1770's two K-weighting stages, designed for any sample rate (as pyloudnorm does). */
export function kWeighting(sr: number): [Biquad, Biquad] {
  // Stage 1: high shelf, +4 dB above ~1.7 kHz (the head's effect).
  const G = 3.99984385397;
  const Q = 0.7071752369554193;
  const fc = 1681.974450955533;
  const A = 10 ** (G / 40);
  let w0 = (2 * Math.PI * fc) / sr;
  let alpha = Math.sin(w0) / (2 * Q);
  let cos = Math.cos(w0);
  const sq = 2 * Math.sqrt(A) * alpha;
  let a0 = A + 1 - (A - 1) * cos + sq;
  const shelf: Biquad = {
    b: [
      (A * (A + 1 + (A - 1) * cos + sq)) / a0,
      (-2 * A * (A - 1 + (A + 1) * cos)) / a0,
      (A * (A + 1 + (A - 1) * cos - sq)) / a0,
    ],
    a: [(2 * (A - 1 - (A + 1) * cos)) / a0, (A + 1 - (A - 1) * cos - sq) / a0],
  };
  // Stage 2: high-pass at ~38 Hz (the RLB curve).
  const fcH = 38.13547087602444;
  const QH = 0.5003270373238773;
  w0 = (2 * Math.PI * fcH) / sr;
  alpha = Math.sin(w0) / (2 * QH);
  cos = Math.cos(w0);
  a0 = 1 + alpha;
  const hp: Biquad = {
    b: [(1 + cos) / 2 / a0, -(1 + cos) / a0, (1 + cos) / 2 / a0],
    a: [(-2 * cos) / a0, (1 - alpha) / a0],
  };
  return [shelf, hp];
}

function filter(x: Float32Array, f: Biquad): Float32Array {
  const y = new Float32Array(x.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  const [b0, b1, b2] = f.b;
  const [a1, a2] = f.a;
  for (let i = 0; i < x.length; i++) {
    const v = x[i]!;
    const out = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = v;
    y2 = y1;
    y1 = out;
    y[i] = out;
  }
  return y;
}

/** Mean-square energy of each 400 ms block (75% overlap) of K-weighted mono audio. */
export function blockEnergies(pcm: Float32Array, sr: number): number[] {
  const [shelf, hp] = kWeighting(sr);
  const k = filter(filter(pcm, shelf), hp);
  const size = Math.round(sr * 0.4);
  const step = Math.round(size / 4);
  const out: number[] = [];
  for (let start = 0; start + size <= k.length; start += step) {
    let sum = 0;
    for (let i = start; i < start + size; i++) sum += k[i]! * k[i]!;
    out.push(sum / size);
  }
  return out;
}

const lufs = (energy: number) => -0.691 + 10 * Math.log10(energy);

/** Gated integrated loudness (LUFS) of blocks from one or more spots of a song; null if silent. */
export function integratedLoudness(energies: number[]): number | null {
  const loud = energies.filter((e) => e > 0 && lufs(e) > -70);
  if (!loud.length) return null;
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const relative = lufs(mean(loud)) - 10;
  const gated = loud.filter((e) => lufs(e) > relative);
  return lufs(mean(gated.length ? gated : loud));
}

/** ReplayGain 2 tags are relative to -18 LUFS: a gain of -6 dB means the song is at -12. */
export const loudnessFromReplayGain = (gainDb: number) => -18 - gainDb;

export { parseGainDb } from '../tags/types';

/** Volume (0–1) for a song of this loudness: louder than the target is turned down. */
export function levelGain(loudness: number | null | undefined, target = TARGET_LUFS): number {
  if (loudness == null || !Number.isFinite(loudness)) return 1;
  const db = Math.max(-MAX_CUT_DB, Math.min(0, target - loudness));
  return 10 ** (db / 20);
}

/** The song's gain for the chosen mode; album mode uses the album's loudness when known. */
export function trackLevel(
  t: { loudness?: number | null; albumLoudness?: number | null },
  mode: LevelMode,
): number {
  if (mode === 'off') return 1;
  return levelGain(mode === 'album' ? (t.albumLoudness ?? t.loudness) : t.loudness);
}
