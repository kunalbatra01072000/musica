import { breathe, cosine, magnitudes, mean, pearson, quantile } from './dsp';

/**
 * Song analysis for remixes, from 16 kHz mono PCM: tempo and beat grid, bars (downbeats), key,
 * loudness, per-bar energy and phrase-level sections with a "hook" score (chorus / drop).
 * Bump ANALYSIS_VERSION when the results change so cached analyses are redone.
 */
export const ANALYSIS_VERSION = 1;
export const RATE = 16000;
const HOP = 256;
const FPS = RATE / HOP;
const NFFT = 1024;
const CHROMA_N = 4096;
const CHROMA_HOP = 2048;
const N_BANDS = 12;

export type SegmentLabel = 'intro' | 'verse' | 'build' | 'chorus' | 'break' | 'outro';

export interface Segment {
  /** First bar (index into `bars`) and the bar after the last. */
  start: number;
  end: number;
  label: SegmentLabel;
  /** Mean energy, 0..1 within the song. */
  energy: number;
  /** How strongly this music comes back elsewhere in the song, 0..1 within the song. */
  repeat: number;
  /** How hook-like (chorus / drop) it is, 0..1. */
  hook: number;
}

export interface Rhythm {
  version: number;
  duration: number;
  /** Tempo of the beat grid. */
  bpm: number;
  /** Programmed / click-tight tempo: the beats are an exact grid. */
  steady: boolean;
  /** Beat times (s). */
  beats: number[];
  /** Bar start times (s), every 4th beat from the first downbeat. */
  bars: number[];
  /** Tonic pitch class (0 = C) and mode. */
  key: number;
  minor: boolean;
  /** 0..1; under ~0.15 the key is a guess. */
  keyConfidence: number;
  /** Loudness of the loud parts (dBFS RMS). */
  loudness: number;
  /** Per bar, 0..1 within the song. */
  energy: number[];
  segments: Segment[];
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

// ---------- Frame features ----------

/**
 * Per-frame measurements: everything heavy (FFTs) happens here, in TS (extractFeatures) or natively
 * (MusicaMedia.remixFeatures, which mirrors it exactly and is far faster than JS on a phone).
 */
export interface RawFeatures {
  samples: number;
  /** Frames every HOP samples. */
  n: number;
  /** Spectral flux and its part below ~160 Hz (kicks, bass: marks downbeats). */
  flux: Float32Array;
  low: Float32Array;
  /** Log band energies, row-major [n × N_BANDS] (timbre). */
  bands: Float32Array;
  /** Linear RMS per frame. */
  rms: Float32Array;
  /** Chroma frames every CHROMA_HOP samples, row-major [n2 × 12], each summing to 1. */
  n2: number;
  chroma: Float32Array;
  /** Tonal energy per chroma frame. */
  weight: Float32Array;
}

interface Frames {
  n: number;
  /** Spectral flux (normalised onset strength). */
  onset: Float32Array;
  low: Float32Array;
  bands: Float32Array;
  rms: Float32Array;
}

/** Parses MusicaMedia.remixFeatures' output (see Features.kt). */
export function parseFeatures(buf: ArrayBuffer): RawFeatures {
  const head = new DataView(buf, 0, 12);
  const samples = head.getInt32(0, true);
  const n = head.getInt32(4, true);
  const n2 = head.getInt32(8, true);
  let off = 12;
  const take = (len: number) => {
    const a = new Float32Array(buf.slice(off, off + len * 4));
    off += len * 4;
    return a;
  };
  return {
    samples,
    n,
    flux: take(n),
    low: take(n),
    bands: take(n * N_BANDS),
    rms: take(n),
    n2,
    chroma: take(n2 * 12),
    weight: take(n2),
  };
}

export async function extractFeatures(pcm: Float32Array): Promise<RawFeatures> {
  const n = Math.floor(pcm.length / HOP) + 1;
  const bins = NFFT / 2 + 1;
  const binHz = RATE / NFFT;
  const lowBins = Math.round(160 / binHz);
  const edges = Array.from({ length: N_BANDS + 1 }, (_, i) =>
    Math.max(1, Math.round((40 * Math.pow(8000 / 40, i / N_BANDS)) / binHz)),
  );
  const mag = new Float64Array(bins);
  const log = new Float64Array(bins);
  const prev = new Float64Array(bins);
  const flux = new Float32Array(n);
  const low = new Float32Array(n);
  const bands = new Float32Array(n * N_BANDS);
  const rms = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    magnitudes(pcm, f * HOP, NFFT, mag);
    let fl = 0;
    let lo = 0;
    for (let k = 1; k < bins; k++) {
      const v = Math.log1p(10 * mag[k]!);
      log[k] = v;
      const d = v - prev[k]!;
      if (d > 0) {
        fl += d;
        if (k <= lowBins) lo += d;
      }
    }
    if (f > 0) {
      flux[f] = fl;
      low[f] = lo;
    }
    prev.set(log);
    for (let b = 0; b < N_BANDS; b++) {
      let e = 0;
      for (let k = edges[b]!; k < Math.min(bins, edges[b + 1]!); k++) e += mag[k]! * mag[k]!;
      bands[f * N_BANDS + b] = Math.log10(1e-9 + e);
    }
    let s = 0;
    const o = f * HOP;
    const m = Math.min(HOP, pcm.length - o);
    for (let i = 0; i < m; i++) s += pcm[o + i]! * pcm[o + i]!;
    rms[f] = m > 0 ? Math.sqrt(s / m) : 0;
    if ((f & 511) === 511) await breathe();
  }
  const ch = await chromaFrames(pcm);
  return {
    samples: pcm.length,
    n,
    flux,
    low,
    bands,
    rms,
    n2: ch.n,
    chroma: ch.chroma,
    weight: ch.weight,
  };
}

/** Removes the local average (≈0.5 s), keeps rises and scales to unit deviation. */
function normaliseOnset(x: Float32Array): Float32Array {
  const n = x.length;
  const out = new Float32Array(n);
  const half = 16;
  let sum = 0;
  for (let i = 0; i < Math.min(n, half); i++) sum += x[i]!;
  for (let i = 0; i < n; i++) {
    if (i + half < n) sum += x[i + half]!;
    if (i - half - 1 >= 0) sum -= x[i - half - 1]!;
    const count = Math.min(n - 1, i + half) - Math.max(0, i - half) + 1;
    out[i] = Math.max(0, x[i]! - sum / count);
  }
  let ss = 0;
  for (let i = 0; i < n; i++) ss += out[i]! * out[i]!;
  const sd = Math.sqrt(ss / Math.max(1, n)) || 1;
  for (let i = 0; i < n; i++) out[i] = out[i]! / sd;
  return out;
}

// ---------- Tempo and beats ----------

/** Tempo (BPM) from the onset autocorrelation, with a mild preference for ~120 BPM. */
export function estimateTempo(onset: Float32Array, fps = FPS): number {
  const minL = Math.floor((fps * 60) / 200);
  const maxL = Math.ceil((fps * 60) / 60);
  const n = onset.length;
  const ac = new Float64Array(2 * maxL + 2);
  for (let L = 1; L < ac.length && L < n; L++) {
    let s = 0;
    for (let i = 0; i + L < n; i++) s += onset[i]! * onset[i + L]!;
    ac[L] = s / (n - L);
  }
  const score = (L: number) => {
    const bpm = (60 * fps) / L;
    const prior = Math.exp(-0.5 * Math.log2(bpm / 120) ** 2);
    return prior * ac[L]!;
  };
  let best = minL;
  for (let L = minL; L <= maxL; L++) if (score(L) > score(best)) best = L;
  // Parabolic refinement of the peak.
  const a = ac[best - 1] ?? 0;
  const b = ac[best]!;
  const c = ac[best + 1] ?? 0;
  const den = a - 2 * b + c;
  const shift = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den)) : 0;
  return (60 * fps) / (best + shift);
}

/** Dynamic-programming beat tracker (Ellis 2007): beat positions in frames. */
export function trackBeats(onset: Float32Array, bpm: number, fps = FPS, tightness = 100): number[] {
  const n = onset.length;
  const period = (60 * fps) / bpm;
  // Light smoothing around each frame.
  const local = new Float64Array(n);
  const w = Math.max(1, Math.round(period / 16));
  for (let t = 0; t < n; t++) {
    let s = 0;
    let ws = 0;
    for (let d = -w; d <= w; d++) {
      const k = Math.exp(-0.5 * (d / (w / 2 || 1)) ** 2);
      const i = t + d;
      if (i >= 0 && i < n) {
        s += k * onset[i]!;
        ws += k;
      }
    }
    local[t] = s / ws;
  }
  const cum = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  const lo = Math.max(1, Math.round(period / 2));
  const hi = Math.round(2 * period);
  for (let t = 0; t < n; t++) {
    let best = -Infinity;
    let arg = -1;
    for (let tau = Math.max(0, t - hi); tau <= t - lo; tau++) {
      const v = cum[tau]! - tightness * Math.log((t - tau) / period) ** 2;
      if (v > best) {
        best = v;
        arg = tau;
      }
    }
    cum[t] = local[t]! + (arg >= 0 ? best : 0);
    back[t] = arg;
  }
  // Last beat: the last strong local maximum of the cumulative score.
  const maxima: number[] = [];
  for (let t = 1; t < n - 1; t++)
    if (cum[t]! > cum[t - 1]! && cum[t]! >= cum[t + 1]!) maxima.push(t);
  if (!maxima.length) return [];
  const med = quantile(
    maxima.map((t) => cum[t]!),
    0.5,
  );
  let last = maxima[maxima.length - 1]!;
  for (let i = maxima.length - 1; i >= 0; i--) {
    if (cum[maxima[i]!]! >= 0.5 * med) {
      last = maxima[i]!;
      break;
    }
  }
  const beats: number[] = [];
  for (let t = last; t >= 0; t = back[t]!) beats.push(t);
  beats.reverse();
  // Drop beats in silent / weak lead-in and tail.
  const thr = 0.5 * Math.sqrt(mean(Array.from(local, (x) => x * x)));
  const strength = (b: number) => {
    let m = 0;
    for (let d = -2; d <= 2; d++) m = Math.max(m, local[b + d] ?? 0);
    return m;
  };
  let s = 0;
  while (s < beats.length && strength(beats[s]!) < thr) s++;
  let e = beats.length;
  while (e > s && strength(beats[e - 1]!) < thr) e--;
  return beats.slice(s, e);
}

/**
 * Least-squares straight grid through the beats; "steady" when nearly all beats sit on it
 * (programmed music), in which case the exact grid replaces the tracked beats.
 */
export function fitGrid(beats: number[]): { beats: number[]; bpm: number; steady: boolean } {
  if (beats.length < 8) {
    const d = beats.length > 1 ? (beats[beats.length - 1]! - beats[0]!) / (beats.length - 1) : 0.5;
    return { beats, bpm: 60 / d, steady: false };
  }
  let use = beats.map((_, i) => i);
  let a = 0;
  let b = 0;
  for (let iter = 0; iter < 3; iter++) {
    const xs = use;
    const mx = mean(xs);
    const my = mean(xs.map((i) => beats[i]!));
    let sxy = 0;
    let sxx = 0;
    for (const i of xs) {
      sxy += (i - mx) * (beats[i]! - my);
      sxx += (i - mx) ** 2;
    }
    b = sxy / sxx;
    a = my - b * mx;
    use = beats.map((_, i) => i).filter((i) => Math.abs(beats[i]! - (a + b * i)) < 0.05);
    if (use.length < beats.length / 2) break;
  }
  const close = beats.filter((t, i) => Math.abs(t - (a + b * i)) < 0.035).length;
  const steady = close >= 0.85 * beats.length;
  if (steady) return { beats: beats.map((_, i) => a + b * i), bpm: 60 / b, steady };
  return { beats, bpm: 60 / b, steady };
}

// ---------- Harmony ----------

async function chromaFrames(
  pcm: Float32Array,
): Promise<{ chroma: Float32Array; n: number; weight: Float32Array }> {
  const n = Math.floor(pcm.length / CHROMA_HOP) + 1;
  const bins = CHROMA_N / 2 + 1;
  const binHz = RATE / CHROMA_N;
  const kLo = Math.ceil(60 / binHz);
  const kHi = Math.floor(2100 / binHz);
  const pcOf = new Int8Array(bins).fill(-1);
  const wOf = new Float32Array(bins);
  for (let k = kLo; k <= kHi; k++) {
    const p = 69 + 12 * Math.log2((k * binHz) / 440);
    const r = Math.round(p);
    pcOf[k] = ((r % 12) + 12) % 12;
    wOf[k] = Math.cos(Math.PI * (p - r)) ** 2;
  }
  const mag = new Float64Array(bins);
  const chroma = new Float32Array(n * 12);
  const weight = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    magnitudes(pcm, f * CHROMA_HOP, CHROMA_N, mag);
    let total = 0;
    for (let k = kLo; k <= kHi; k++) {
      const v = Math.sqrt(mag[k]!) * wOf[k]!;
      const c = f * 12 + pcOf[k]!;
      chroma[c] = chroma[c]! + v;
      total += v;
    }
    weight[f] = total;
    if (total > 0) for (let c = 0; c < 12; c++) chroma[f * 12 + c] = chroma[f * 12 + c]! / total;
    if ((f & 127) === 127) await breathe();
  }
  return { chroma, n, weight };
}

const MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

/** Krumhansl–Schmuckler key from a 12-bin pitch-class profile. */
export function detectKey(profile: ArrayLike<number>): {
  key: number;
  minor: boolean;
  confidence: number;
} {
  const scores: { key: number; minor: boolean; r: number }[] = [];
  for (let k = 0; k < 12; k++) {
    const rot = Array.from({ length: 12 }, (_, i) => profile[(i + k) % 12]!);
    scores.push({ key: k, minor: false, r: pearson(rot, MAJOR) });
    scores.push({ key: k, minor: true, r: pearson(rot, MINOR) });
  }
  scores.sort((a, b) => b.r - a.r);
  const best = scores[0]!;
  return {
    key: best.key,
    minor: best.minor,
    confidence: clamp01((best.r - scores[1]!.r) * 4 + best.r * 0.2),
  };
}

// ---------- Structure ----------

/** Bar-level self-similarity (0..1): harmony (per-beat chroma) and timbre. */
function similarity(barChroma: Float32Array[], barTimbre: Float32Array[]): Float32Array[] {
  const n = barChroma.length;
  const S = Array.from({ length: n }, () => new Float32Array(n));
  for (let i = 0; i < n; i++) {
    for (let j = i; j < n; j++) {
      const v =
        0.6 * cosine(barChroma[i]!, barChroma[j]!) +
        0.4 * ((1 + cosine(barTimbre[i]!, barTimbre[j]!)) / 2);
      S[i]![j] = v;
      S[j]![i] = v;
    }
  }
  return S;
}

/** Checkerboard novelty along the diagonal plus energy jumps, 0..1. */
function novelty(S: Float32Array[], energy: number[], w = 4): number[] {
  const n = S.length;
  const nov = new Array<number>(n).fill(0);
  for (let b = 1; b < n; b++) {
    let s = 0;
    let c = 0;
    for (let i = -w; i < w; i++) {
      for (let j = -w; j < w; j++) {
        const x = b + i;
        const y = b + j;
        if (x < 0 || y < 0 || x >= n || y >= n) continue;
        s += i < 0 === j < 0 ? S[x]![y]! : -S[x]![y]!;
        c++;
      }
    }
    nov[b] = Math.max(0, c ? s / c : 0) + 0.5 * Math.abs(energy[b]! - energy[b - 1]!);
  }
  const mx = Math.max(1e-9, ...nov);
  return nov.map((v) => v / mx);
}

const LENGTH_BONUS: Record<number, number> = {
  2: -0.15,
  4: 0.2,
  6: 0,
  8: 0.35,
  10: -0.05,
  12: 0.15,
  16: 0.25,
  24: 0.1,
  32: 0.05,
};
const SEGMENT_COST = 0.5;

/** Splits bars into phrase-length sections (mostly 4/8/16 bars) at novelty peaks. */
export function segmentBars(nov: number[]): [number, number][] {
  const n = nov.length;
  if (n <= 4) return n ? [[0, n]] : [];
  const lengths = Object.keys(LENGTH_BONUS).map(Number);
  const best = new Array<number>(n + 1).fill(-Infinity);
  const from = new Array<number>(n + 1).fill(-1);
  best[0] = 0;
  for (let b = 1; b <= n; b++) {
    const cands = b === n ? Array.from({ length: Math.min(n, 32) }, (_, i) => i + 1) : lengths;
    for (const L of cands) {
      const a = b - L;
      if (a < 0 || best[a] === -Infinity) continue;
      const v = best[a]! + (b < n ? nov[b]! : 0) + (LENGTH_BONUS[L] ?? 0) - SEGMENT_COST;
      if (v > best[b]!) {
        best[b] = v;
        from[b] = a;
      }
    }
  }
  const out: [number, number][] = [];
  for (let b = n; b > 0; b = from[b]!) out.push([from[b]!, b]);
  return out.reverse();
}

/** Mean similarity along the diagonal starting at (a, c) for `len` bars. */
function diag(S: Float32Array[], a: number, c: number, len: number): number {
  let s = 0;
  let k = 0;
  for (; k < len && a + k < S.length && c + k < S.length; k++) s += S[a + k]![c + k]!;
  return k >= Math.max(2, len * 0.75) ? s / k : 0;
}

function describeSegments(
  spans: [number, number][],
  S: Float32Array[],
  energy: number[],
): Segment[] {
  const n = S.length;
  const raw = spans.map(([a, b]) => {
    const len = b - a;
    let rep = 0;
    for (let c = 0; c < n; c++)
      if (Math.abs(c - a) >= Math.max(4, len / 2)) rep = Math.max(rep, diag(S, a, c, len));
    return { a, b, len, rep, e: mean(energy, a, b) };
  });
  const rMin = Math.min(...raw.map((r) => r.rep));
  const rMax = Math.max(...raw.map((r) => r.rep));
  const eMin = Math.min(...raw.map((r) => r.e));
  const eMax = Math.max(...raw.map((r) => r.e));
  const segs: Segment[] = raw.map((r, i) => {
    const repeat = rMax > rMin ? (r.rep - rMin) / (rMax - rMin) : 0.5;
    const en = eMax > eMin ? (r.e - eMin) / (eMax - eMin) : 0.5;
    let hook = 0.5 * repeat + 0.5 * en;
    if (i === 0) hook *= 0.6;
    if (i === raw.length - 1) hook *= 0.7;
    if (r.len < 4) hook *= 0.5;
    return {
      start: r.a,
      end: r.b,
      label: 'verse',
      energy: round3(r.e),
      repeat: round3(repeat),
      hook: round3(hook),
    };
  });
  labelSegments(segs);
  return segs;
}

export function labelSegments(segs: Segment[]): void {
  if (!segs.length) return;
  const top = Math.max(...segs.map((s) => s.hook));
  const medE = quantile(
    segs.map((s) => s.energy),
    0.5,
  );
  segs.forEach((s, i) => {
    if (s.hook >= 0.75 * top && s.energy >= medE && s.end - s.start >= 4) s.label = 'chorus';
    else if (i === 0) s.label = 'intro';
    else if (i === segs.length - 1) s.label = 'outro';
    else if (s.energy < 0.35) s.label = 'break';
    else s.label = 'verse';
  });
  segs.forEach((s, i) => {
    const next = segs[i + 1];
    if (s.label === 'verse' && next?.label === 'chorus' && s.energy < next.energy)
      s.label = 'build';
  });
}

// ---------- Main ----------

export async function analyzeRhythm(pcm: Float32Array): Promise<Rhythm> {
  return analyzeFeatures(await extractFeatures(pcm));
}

export async function analyzeFeatures(raw: RawFeatures): Promise<Rhythm> {
  const duration = raw.samples / RATE;
  const fr: Frames = {
    n: raw.n,
    onset: normaliseOnset(raw.flux),
    low: normaliseOnset(raw.low),
    bands: raw.bands,
    rms: raw.rms,
  };
  const tempo = estimateTempo(fr.onset);
  await breathe();
  // Track, then track again at the tempo the beats themselves imply (the autocorrelation peak is
  // only frame-accurate; the DP's tightness needs the real period).
  const first = fitGrid(trackBeats(fr.onset, tempo).map((f) => f / FPS));
  await breathe();
  const refined = Math.abs(first.bpm / tempo - 1) < 0.08 ? first.bpm : tempo;
  const grid = fitGrid(trackBeats(fr.onset, refined).map((f) => f / FPS));
  await breathe();
  const beats = grid.beats;
  const ch = { n: raw.n2, chroma: raw.chroma, weight: raw.weight };

  // Key from the whole song (louder frames count more).
  const profile = new Float64Array(12);
  for (let f = 0; f < ch.n; f++)
    for (let c = 0; c < 12; c++) profile[c] = profile[c]! + ch.chroma[f * 12 + c]! * ch.weight[f]!;
  const key = detectKey(profile);

  // Per-beat chroma.
  const beatChroma = beats.map((t, i) => {
    const end = beats[i + 1] ?? t + 60 / grid.bpm;
    const v = new Float32Array(12);
    const c0 = Math.max(0, Math.floor((t * RATE) / CHROMA_HOP));
    const c1 = Math.min(ch.n, Math.max(c0 + 1, Math.ceil((end * RATE) / CHROMA_HOP)));
    for (let f = c0; f < c1; f++)
      for (let c = 0; c < 12; c++) v[c] = v[c]! + ch.chroma[f * 12 + c]!;
    return v;
  });

  // Downbeat phase: kicks/bass and chord changes land on bar starts.
  const lowAt = (t: number) => {
    const f = Math.round(t * FPS);
    let m = 0;
    for (let d = -2; d <= 2; d++) m = Math.max(m, fr.low[f + d] ?? 0);
    return m;
  };
  const change = beats.map((_, i) => (i ? 1 - cosine(beatChroma[i - 1]!, beatChroma[i]!) : 0));
  const lowAll = mean(beats.map(lowAt)) || 1;
  const chAll = mean(change) || 1;
  let phase = 0;
  let phaseScore = -Infinity;
  for (let p = 0; p < 4; p++) {
    const idx = beats.map((_, i) => i).filter((i) => i % 4 === p);
    const s =
      mean(idx.map((i) => lowAt(beats[i]!))) / lowAll + mean(idx.map((i) => change[i]!)) / chAll;
    if (s > phaseScore) {
      phaseScore = s;
      phase = p;
    }
  }
  const barBeat: number[] = [];
  for (let i = phase; i + 4 <= beats.length; i += 4) barBeat.push(i);
  const bars = barBeat.map((i) => beats[i]!);

  // Per-bar loudness, harmony (4 beat chromas) and timbre.
  const barEnd = (k: number) => beats[barBeat[k]! + 4] ?? bars[k]! + 240 / grid.bpm;
  const barDb = bars.map((t, k) => {
    const f0 = Math.floor(t * FPS);
    const f1 = Math.max(f0 + 1, Math.floor(barEnd(k) * FPS));
    return 20 * Math.log10(1e-6 + mean(fr.rms, f0, Math.min(fr.n, f1)));
  });
  const lo = quantile(barDb, 0.1);
  const hi = quantile(barDb, 0.95);
  const energy = barDb.map((d) => round3(hi - lo > 1 ? clamp01((d - lo) / (hi - lo)) : 0.5));
  const barChroma = barBeat.map((i) => {
    const v = new Float32Array(48);
    for (let j = 0; j < 4; j++) {
      const c = beatChroma[i + j]!;
      let norm = 0;
      for (let x = 0; x < 12; x++) norm += c[x]! * c[x]!;
      norm = Math.sqrt(norm) || 1;
      for (let x = 0; x < 12; x++) v[j * 12 + x] = c[x]! / norm;
    }
    return v;
  });
  const barTimbreRaw = bars.map((t, k) => {
    const f0 = Math.floor(t * FPS);
    const f1 = Math.min(fr.n, Math.max(f0 + 1, Math.floor(barEnd(k) * FPS)));
    const v = new Float32Array(N_BANDS);
    for (let f = f0; f < f1; f++)
      for (let b = 0; b < N_BANDS; b++) v[b] = v[b]! + fr.bands[f * N_BANDS + b]! / (f1 - f0);
    return v;
  });
  const barTimbre = barTimbreRaw.map((v) => v.slice());
  for (let b = 0; b < N_BANDS; b++) {
    const col = barTimbreRaw.map((v) => v[b]!);
    const m = mean(col);
    const sd = Math.sqrt(mean(col.map((x) => (x - m) ** 2))) || 1;
    barTimbre.forEach((v) => (v[b] = (v[b]! - m) / sd));
  }
  await breathe();

  const S = similarity(barChroma, barTimbre);
  const segments = bars.length ? describeSegments(segmentBars(novelty(S, energy)), S, energy) : [];

  return {
    version: ANALYSIS_VERSION,
    duration: round3(duration),
    bpm: Math.round(grid.bpm * 100) / 100,
    steady: grid.steady,
    beats: beats.map(round3),
    bars: bars.map(round3),
    key: key.key,
    minor: key.minor,
    keyConfidence: round3(key.confidence),
    loudness: Math.round(quantile(barDb, 0.9) * 10) / 10,
    energy,
    segments,
  };
}

// ---------- Lyrics ----------

export interface TimedLine {
  start: number;
  end: number;
  text: string;
}

const normLine = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Chorus spans from synced lyrics: runs of lines that are sung more than once (a chorus repeats
 * its words; verses don't). Returns [start, end] seconds.
 */
export function lyricChorus(lines: TimedLine[]): [number, number][] {
  const counts = new Map<string, number>();
  for (const l of lines) {
    const k = normLine(l.text);
    if (k.split(' ').length >= 2) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const repeated = lines.map((l) => (counts.get(normLine(l.text)) ?? 0) >= 2);
  const out: [number, number][] = [];
  let i = 0;
  while (i < lines.length) {
    if (!repeated[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < lines.length && repeated[j + 1] && lines[j + 1]!.start - lines[j]!.end < 4) j++;
    if (j > i) out.push([lines[i]!.start, lines[j]!.end]);
    i = j + 1;
  }
  return out;
}
