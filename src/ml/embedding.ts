/**
 * Audio embeddings are stored small: a fixed random projection (1280 → 128 dims, which keeps
 * cosine similarity close), L2-normalised and quantised to int8, as base64 text.
 */
export const EMB_IN = 1280;
export const EMB_OUT = 128;

let matrix: Int8Array | null = null;

/** Deterministic ±1 matrix (Achlioptas projection), the same on every device and run. */
function projection(): Int8Array {
  if (matrix) return matrix;
  const m = new Int8Array(EMB_IN * EMB_OUT);
  let s = 0x9e3779b9;
  for (let i = 0; i < m.length; i++) {
    // mulberry32
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    m[i] = ((t ^ (t >>> 14)) >>> 0) & 1 ? 1 : -1;
  }
  matrix = m;
  return m;
}

/** Projects a 1280-d embedding and L2-normalises it. */
export function project(v: ArrayLike<number>): Float32Array {
  const m = projection();
  const out = new Float32Array(EMB_OUT);
  for (let i = 0; i < EMB_IN; i++) {
    const x = v[i] ?? 0;
    if (!x) continue;
    const row = i * EMB_OUT;
    for (let j = 0; j < EMB_OUT; j++) out[j] = out[j]! + x * m[row + j]!;
  }
  return normalize(out);
}

export function normalize(v: Float32Array): Float32Array {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  return v.map((x) => x / n);
}

export function encode(v: Float32Array): string {
  let s = '';
  for (const x of v) s += String.fromCharCode(Math.max(-127, Math.min(127, Math.round(x * 127))) & 0xff);
  return btoa(s);
}

export function decode(b64: string): Int8Array {
  const s = atob(b64);
  const out = new Int8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = (s.charCodeAt(i) << 24) >> 24;
  return out;
}

/** Cosine similarity of two encoded unit vectors (≈ −1…1). */
export function similarity(a: Int8Array, b: Int8Array): number {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += a[i]! * b[i]!;
  return d / (127 * 127);
}

/** Mean of several encoded vectors, renormalised and re-encoded (e.g. an album or artist). */
export function centroid(vs: Int8Array[]): Int8Array | null {
  if (!vs.length) return null;
  const sum = new Float32Array(vs[0]!.length);
  for (const v of vs) for (let i = 0; i < v.length; i++) sum[i] = sum[i]! + v[i]!;
  return decode(encode(normalize(sum)));
}
