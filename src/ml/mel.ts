/**
 * Mel-spectrogram matching Essentia's TensorflowInputMusiCNN (the input of Discogs-EffNet):
 * 16 kHz mono, 512-sample Hann frames, hop 256, power spectrum → 96 Slaney mel bands
 * (unit_tri, 0–8 kHz) → log10(1 + 10000·x). The model looks at patches of 128 frames.
 */
export const SR = 16000;
export const N_FFT = 512;
export const HOP = 256;
export const N_MELS = 96;
export const PATCH = 128;
export const PATCH_HOP = 62;
const BINS = N_FFT / 2 + 1;

// ---------- Slaney mel scale ----------

const F_SP = 200 / 3;
const MIN_LOG_HZ = 1000;
const MIN_LOG_MEL = MIN_LOG_HZ / F_SP;
const LOGSTEP = Math.log(6.4) / 27;

export const hzToMel = (f: number) =>
  f < MIN_LOG_HZ ? f / F_SP : MIN_LOG_MEL + Math.log(f / MIN_LOG_HZ) / LOGSTEP;
export const melToHz = (m: number) =>
  m < MIN_LOG_MEL ? m * F_SP : MIN_LOG_HZ * Math.exp(LOGSTEP * (m - MIN_LOG_MEL));

interface Band {
  start: number;
  weights: Float32Array;
}

let bank: Band[] | null = null;

/** Triangular filters over FFT bins, each normalised to unit area in Hz (Slaney / unit_tri). */
export function melFilterbank(): Band[] {
  if (bank) return bank;
  const lo = hzToMel(0);
  const hi = hzToMel(SR / 2);
  const edges = Array.from({ length: N_MELS + 2 }, (_, i) =>
    melToHz(lo + ((hi - lo) * i) / (N_MELS + 1)),
  );
  const binHz = (k: number) => (k * SR) / N_FFT;
  const out: Band[] = [];
  for (let m = 0; m < N_MELS; m++) {
    const f0 = edges[m]!;
    const f1 = edges[m + 1]!;
    const f2 = edges[m + 2]!;
    const norm = 2 / (f2 - f0);
    const w: number[] = [];
    let start = -1;
    for (let k = 0; k < BINS; k++) {
      const f = binHz(k);
      const v = f <= f0 || f >= f2 ? 0 : f <= f1 ? (f - f0) / (f1 - f0) : (f2 - f) / (f2 - f1);
      if (v > 0) {
        if (start < 0) start = k;
        w[k - start] = v * norm;
      } else if (start >= 0) break;
    }
    out.push({ start: Math.max(0, start), weights: Float32Array.from(w) });
  }
  bank = out;
  return out;
}

// ---------- FFT (radix-2, in place) ----------

let tw: { cos: Float64Array; sin: Float64Array; rev: Uint16Array } | null = null;
function twiddles() {
  if (tw) return tw;
  const n = N_FFT;
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((-2 * Math.PI * i) / n);
    sin[i] = Math.sin((-2 * Math.PI * i) / n);
  }
  const bits = Math.log2(n);
  const rev = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  tw = { cos, sin, rev };
  return tw;
}

const re = new Float64Array(N_FFT);
const im = new Float64Array(N_FFT);

/** Power spectrum (|X|²) of one real frame of N_FFT samples into `out` (BINS values). */
export function powerSpectrum(frame: Float64Array, out: Float64Array): void {
  const n = N_FFT;
  const { cos, sin, rev } = twiddles();
  im.fill(0);
  for (let i = 0; i < n; i++) re[rev[i]!] = frame[i]!;
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let i = 0; i < n; i += size) {
      for (let j = 0; j < half; j++) {
        const k = j * step;
        const a = i + j;
        const b = a + half;
        const tr = re[b]! * cos[k]! - im[b]! * sin[k]!;
        const ti = re[b]! * sin[k]! + im[b]! * cos[k]!;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a] = re[a]! + tr;
        im[a] = im[a]! + ti;
      }
    }
  }
  for (let k = 0; k < BINS; k++) out[k] = re[k]! * re[k]! + im[k]! * im[k]!;
}

let hann: Float64Array | null = null;
function hannWindow() {
  if (hann) return hann;
  const w = new Float64Array(N_FFT);
  // Symmetric Hann, not normalised (Essentia's Windowing defaults).
  for (let i = 0; i < N_FFT; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N_FFT - 1));
  hann = w;
  return w;
}

export interface Mel {
  /** Row-major [frames × N_MELS]. */
  data: Float32Array;
  frames: number;
}

/** Log-mel frames for 16 kHz mono PCM. The first frame is centred on sample 0 (zero padded). */
export function melSpectrogram(pcm: Float32Array): Mel {
  const frames = pcm.length ? Math.floor(pcm.length / HOP) + 1 : 0;
  const data = new Float32Array(frames * N_MELS);
  const filters = melFilterbank();
  const w = hannWindow();
  const frame = new Float64Array(N_FFT);
  const power = new Float64Array(BINS);
  for (let f = 0; f < frames; f++) {
    const start = f * HOP - N_FFT / 2;
    for (let i = 0; i < N_FFT; i++) {
      const s = start + i;
      frame[i] = s >= 0 && s < pcm.length ? pcm[s]! * w[i]! : 0;
    }
    powerSpectrum(frame, power);
    const row = f * N_MELS;
    for (let m = 0; m < N_MELS; m++) {
      const { start: k0, weights } = filters[m]!;
      let e = 0;
      for (let j = 0; j < weights.length; j++) e += weights[j]! * power[k0 + j]!;
      data[row + m] = Math.log10(1 + 10000 * e);
    }
  }
  return { data, frames };
}

/** Cuts [PATCH × N_MELS] patches every `hop` frames (short input yields one zero-padded patch). */
export function patches(mel: Mel, hop = PATCH_HOP): Float32Array[] {
  const size = PATCH * N_MELS;
  if (!mel.frames) return [];
  if (mel.frames < PATCH) {
    const p = new Float32Array(size);
    p.set(mel.data);
    return [p];
  }
  const out: Float32Array[] = [];
  for (let s = 0; s + PATCH <= mel.frames; s += hop)
    out.push(mel.data.slice(s * N_MELS, s * N_MELS + size));
  return out;
}
