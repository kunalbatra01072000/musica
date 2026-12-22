/** Small DSP helpers for song analysis (any power-of-two FFT size, Hann windows). */

interface Fft {
  n: number;
  cos: Float64Array;
  sin: Float64Array;
  rev: Uint32Array;
  re: Float64Array;
  im: Float64Array;
  window: Float64Array;
}

const ffts = new Map<number, Fft>();

function fft(n: number): Fft {
  let f = ffts.get(n);
  if (f) return f;
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((-2 * Math.PI * i) / n);
    sin[i] = Math.sin((-2 * Math.PI * i) / n);
  }
  const bits = Math.round(Math.log2(n));
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  const window = new Float64Array(n);
  for (let i = 0; i < n; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  f = { n, cos, sin, rev, re: new Float64Array(n), im: new Float64Array(n), window };
  ffts.set(n, f);
  return f;
}

/**
 * Magnitude spectrum (n/2 + 1 bins) of the Hann-windowed frame of `pcm` centred on `centre`
 * (zero padded outside the signal).
 */
export function magnitudes(pcm: Float32Array, centre: number, n: number, out: Float64Array): void {
  const f = fft(n);
  const { re, im, rev, cos, sin, window } = f;
  const start = centre - n / 2;
  im.fill(0);
  for (let i = 0; i < n; i++) {
    const s = start + i;
    re[rev[i]!] = s >= 0 && s < pcm.length ? pcm[s]! * window[i]! : 0;
  }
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
  for (let k = 0; k <= n / 2; k++) out[k] = Math.sqrt(re[k]! * re[k]! + im[k]! * im[k]!);
}

export const mean = (xs: ArrayLike<number>, from = 0, to = xs.length): number => {
  let s = 0;
  for (let i = from; i < to; i++) s += xs[i]!;
  return to > from ? s / (to - from) : 0;
};

export function quantile(xs: ArrayLike<number>, q: number): number {
  const a = Array.from(xs).sort((x, y) => x - y);
  if (!a.length) return 0;
  const i = Math.min(a.length - 1, Math.max(0, Math.round(q * (a.length - 1))));
  return a[i]!;
}

/** Cosine similarity of two vectors. */
export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += a[i]! * b[i]!;
    aa += a[i]! * a[i]!;
    bb += b[i]! * b[i]!;
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
}

/** Pearson correlation of two equally long vectors. */
export function pearson(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const ma = mean(a);
  const mb = mean(b);
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]! - ma;
    const y = b[i]! - mb;
    ab += x * y;
    aa += x * x;
    bb += y * y;
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
}

/** Lets the JS thread breathe during long analyses (keeps the UI responsive). */
export const breathe = () => new Promise<void>((r) => setTimeout(r, 0));
