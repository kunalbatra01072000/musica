/**
 * Mood heads (Essentia, trained on Discogs-EffNet embeddings): seven small classifiers that turn
 * the analyser's 1280-d embedding into happy / sad / relaxed / aggressive / party / danceable /
 * acoustic probabilities. They run in plain JS on each audio patch and are averaged per song.
 *
 * assets/models/mood-heads.bin layout (little endian):
 *   'MOOD', u32 version, u32 heads, u32 inputs, u32 hidden
 *   per head: f32 scale[hidden], f32 bias[hidden], f32 out[hidden], f32 outBias
 *   per head: i8 weights[inputs][hidden]   (first layer, scaled per hidden unit)
 * Each head is Dense(relu) → 2-way softmax, stored as a sigmoid of the logit difference.
 */
export const MOOD_KEYS = [
  'happy',
  'sad',
  'relaxed',
  'aggressive',
  'party',
  'dance',
  'acoustic',
] as const;
export type MoodKey = (typeof MOOD_KEYS)[number];
export type MoodScores = Record<MoodKey, number>;

interface Head {
  scale: Float32Array;
  bias: Float32Array;
  out: Float32Array;
  outBias: number;
  weights: Int8Array;
}

export interface MoodHeads {
  inputs: number;
  hidden: number;
  heads: Head[];
}

export function parseMoodHeads(buf: ArrayBuffer): MoodHeads {
  const view = new DataView(buf);
  const magic = String.fromCharCode(...new Uint8Array(buf, 0, 4));
  if (magic !== 'MOOD' || view.getUint32(4, true) !== 1) throw new Error('Unknown mood model');
  const count = view.getUint32(8, true);
  const inputs = view.getUint32(12, true);
  const hidden = view.getUint32(16, true);
  if (count !== MOOD_KEYS.length) throw new Error('Unexpected mood model');
  let off = 20;
  const floats = (n: number) => {
    const a = new Float32Array(n);
    for (let i = 0; i < n; i++, off += 4) a[i] = view.getFloat32(off, true);
    return a;
  };
  const heads: Head[] = [];
  for (let h = 0; h < count; h++) {
    const scale = floats(hidden);
    const bias = floats(hidden);
    const out = floats(hidden);
    const outBias = view.getFloat32(off, true);
    off += 4;
    heads.push({ scale, bias, out, outBias, weights: new Int8Array(0) });
  }
  for (const head of heads) {
    head.weights = new Int8Array(buf.slice(off, off + inputs * hidden));
    off += inputs * hidden;
  }
  if (off !== buf.byteLength) throw new Error('Mood model is truncated');
  return { inputs, hidden, heads };
}

/** Mood probabilities for one embedding, in MOOD_KEYS order. */
export function moodForward(
  model: MoodHeads,
  emb: ArrayLike<number>,
  out = new Float64Array(MOOD_KEYS.length),
) {
  const { inputs, hidden } = model;
  const acc = new Float64Array(hidden);
  for (let h = 0; h < model.heads.length; h++) {
    const head = model.heads[h]!;
    const w = head.weights;
    acc.fill(0);
    for (let i = 0; i < inputs; i++) {
      const e = emb[i]!;
      if (e === 0) continue;
      const row = i * hidden;
      for (let j = 0; j < hidden; j++) acc[j] = acc[j]! + e * w[row + j]!;
    }
    let logit = head.outBias;
    for (let j = 0; j < hidden; j++) {
      const v = acc[j]! * head.scale[j]! + head.bias[j]!;
      if (v > 0) logit += v * head.out[j]!;
    }
    out[h] = 1 / (1 + Math.exp(-logit));
  }
  return out;
}

/** Averages per-patch mood probabilities over a song. */
export function moodAccumulator(model: MoodHeads) {
  const sum = new Float64Array(MOOD_KEYS.length);
  const tmp = new Float64Array(MOOD_KEYS.length);
  let n = 0;
  return {
    add(emb: ArrayLike<number>) {
      moodForward(model, emb, tmp);
      for (let k = 0; k < sum.length; k++) sum[k] = sum[k]! + tmp[k]!;
      n++;
    },
    result(): MoodScores | null {
      if (!n) return null;
      return Object.fromEntries(
        MOOD_KEYS.map((k, i) => [k, Math.round((sum[i]! / n) * 1000) / 1000]),
      ) as MoodScores;
    },
  };
}
