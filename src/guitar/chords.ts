/**
 * Chords for Guitar mode: names, and turning the chord model's per-frame probabilities (or chroma,
 * without the model) into chord spans that change on beats.
 */

/** 0..23: root * 2 + (1 for minor); -1: no chord. */
export type ChordId = number;

export interface ChordSpan {
  /** Seconds. */
  start: number;
  end: number;
  chord: ChordId;
}

export const NO_CHORD = -1;
const SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
/** Keys (tonic pitch class, major) whose chords read better with flats: F, Bb, Eb, Ab, Db. */
const FLAT_MAJOR = new Set([5, 10, 3, 8, 1]);

export const chordRoot = (c: ChordId) => c >> 1;
export const isMinor = (c: ChordId) => (c & 1) === 1;
export const makeChord = (root: number, minor: boolean): ChordId =>
  (((root % 12) + 12) % 12) * 2 + (minor ? 1 : 0);

/** The chord moved by `semitones`. */
export const transpose = (c: ChordId, semitones: number): ChordId =>
  c < 0 ? c : makeChord(chordRoot(c) + semitones, isMinor(c));

/** Whether a key (tonic, mode) is spelt with flats. */
export function flatKey(key: number, minor: boolean): boolean {
  return FLAT_MAJOR.has(minor ? (key + 3) % 12 : key);
}

/** "F#m", "Bb", or "N.C." for no chord. */
export function chordName(c: ChordId, flats = false): string {
  if (c < 0) return 'N.C.';
  return (flats ? FLAT : SHARP)[chordRoot(c)]! + (isMinor(c) ? 'm' : '');
}

const SHAPE_MAJOR = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const SHAPE_MINOR = ['Cm', 'C#m', 'Dm', 'Ebm', 'Em', 'Fm', 'F#m', 'Gm', 'G#m', 'Am', 'Bbm', 'Bm'];

/** A shape to play, spelt the way guitar charts usually do: Bb, Eb, Ab, F#, C#m, G#m. */
export function shapeName(c: ChordId): string {
  if (c < 0) return 'N.C.';
  return (isMinor(c) ? SHAPE_MINOR : SHAPE_MAJOR)[chordRoot(c)]!;
}

/** Chords of a key (I ii iii IV V vi), for the key prior. */
export function diatonic(key: number, minor: boolean): Set<ChordId> {
  const tonic = minor ? (key + 3) % 12 : key;
  return new Set([
    makeChord(tonic, false),
    makeChord(tonic + 2, true),
    makeChord(tonic + 4, true),
    makeChord(tonic + 5, false),
    makeChord(tonic + 7, false),
    makeChord(tonic + 9, true),
  ]);
}

/** BTC's class order: C, Cm, C#, C#m … B, Bm, then no chord (index 24). */
export const CLASSES = 25;

/** Probabilities per frame (frames × 25) from chroma (frames × 12), with major/minor templates. */
export function templateProbs(chroma: Float32Array, frames: number): Float32Array {
  const out = new Float32Array(frames * CLASSES);
  const tpl: number[][] = [];
  for (let r = 0; r < 12; r++)
    for (const third of [4, 3]) {
      const v = new Array<number>(12).fill(0);
      v[r] = 1.2;
      v[(r + third) % 12] = 1;
      v[(r + 7) % 12] = 1;
      const norm = Math.hypot(...v);
      tpl.push(v.map((x) => x / norm));
    }
  const energy = new Float32Array(frames);
  let total = 0;
  for (let f = 0; f < frames; f++) {
    let s = 0;
    for (let k = 0; k < 12; k++) s += chroma[f * 12 + k]!;
    energy[f] = s;
    total += s;
  }
  const quiet = (total / Math.max(1, frames)) * 0.08;
  const scores = new Float64Array(CLASSES);
  for (let f = 0; f < frames; f++) {
    let norm = 0;
    for (let k = 0; k < 12; k++) norm += chroma[f * 12 + k]! ** 2;
    norm = Math.sqrt(norm) || 1;
    for (let c = 0; c < 24; c++) {
      let s = 0;
      for (let k = 0; k < 12; k++) s += tpl[c]![k]! * chroma[f * 12 + k]!;
      scores[c] = s / norm;
    }
    scores[24] = energy[f]! < quiet ? 1 : 0.3;
    let mx = -Infinity;
    for (let c = 0; c < CLASSES; c++) mx = Math.max(mx, scores[c]!);
    let sum = 0;
    for (let c = 0; c < CLASSES; c++) {
      const e = Math.exp(10 * (scores[c]! - mx));
      out[f * CLASSES + c] = e;
      sum += e;
    }
    for (let c = 0; c < CLASSES; c++) out[f * CLASSES + c] = out[f * CLASSES + c]! / sum;
  }
  return out;
}

const classToChord = (k: number): ChordId => (k === 24 ? NO_CHORD : k);

/** Viterbi over per-frame probabilities: a chord tends to stay (sticky transitions). */
export function viterbi(
  probs: Float32Array,
  frames: number,
  prior?: Float32Array,
  stay = 0.95,
): ChordId[] {
  const S = CLASSES;
  if (!frames) return [];
  const lstay = Math.log(stay);
  const lmove = Math.log((1 - stay) / (S - 1));
  const emit = (f: number, s: number) =>
    Math.log(probs[f * S + s]! * (prior ? prior[s]! : 1) + 1e-9);
  let D = new Float64Array(S);
  for (let s = 0; s < S; s++) D[s] = emit(0, s);
  const back = new Uint8Array(frames * S);
  for (let f = 1; f < frames; f++) {
    // Uniform moves: the best way to move is from the best state.
    let best = 0;
    for (let s = 1; s < S; s++) if (D[s]! > D[best]!) best = s;
    const next = new Float64Array(S);
    for (let s = 0; s < S; s++) {
      const st = D[s]! + lstay;
      const mv = D[best]! + lmove;
      if (st >= mv) {
        next[s] = st + emit(f, s);
        back[f * S + s] = s;
      } else {
        next[s] = mv + emit(f, s);
        back[f * S + s] = best;
      }
    }
    D = next;
  }
  let s = 0;
  for (let k = 1; k < S; k++) if (D[k]! > D[s]!) s = k;
  const path = new Array<number>(frames);
  for (let f = frames - 1; f >= 0; f--) {
    path[f] = s;
    s = back[f * S + s]!;
  }
  return path.map(classToChord);
}

/** A mild preference for the key's own chords (when the key is clear). */
export function keyPrior(key: number, minor: boolean, confidence: number): Float32Array {
  const p = new Float32Array(CLASSES).fill(1);
  if (confidence < 0.15) return p;
  for (const c of diatonic(key, minor)) p[c] = 1.4;
  return p;
}

/**
 * Chord per beat (the one most frames in the beat agree on), merged into spans. Without a beat
 * grid, frame-level changes are kept but chords shorter than half a second are dropped.
 */
export function chordsOnBeats(
  path: ChordId[],
  hop: number,
  beats: number[],
  duration: number,
): ChordSpan[] {
  const cells: ChordSpan[] = [];
  const grid = beats.length >= 4;
  if (grid) {
    const edges = [0, ...beats.filter((b) => b > 0.05 && b < duration - 0.05), duration];
    for (let i = 0; i + 1 < edges.length; i++) {
      const a = edges[i]!;
      const b = edges[i + 1]!;
      const votes = new Map<ChordId, number>();
      const f0 = Math.floor(a / hop);
      const f1 = Math.max(f0 + 1, Math.ceil(b / hop));
      for (let f = f0; f < f1 && f < path.length; f++) {
        const c = path[f]!;
        votes.set(c, (votes.get(c) ?? 0) + 1);
      }
      let best = NO_CHORD;
      let n = -1;
      for (const [c, v] of votes) if (v > n) [best, n] = [c, v];
      cells.push({ start: a, end: b, chord: best });
    }
  } else {
    let start = 0;
    for (let f = 1; f <= path.length; f++)
      if (f === path.length || path[f] !== path[f - 1]) {
        cells.push({ start: start * hop, end: Math.min(duration, f * hop), chord: path[start]! });
        start = f;
      }
  }
  const merged = mergeSpans(cells);
  return grid ? merged : mergeSpans(dropShort(merged, 0.5));
}

function mergeSpans(spans: ChordSpan[]): ChordSpan[] {
  const out: ChordSpan[] = [];
  for (const s of spans) {
    const last = out[out.length - 1];
    if (last && last.chord === s.chord) last.end = s.end;
    else out.push({ ...s });
  }
  return out;
}

/** Spans shorter than `min` seconds join their longer neighbour. */
function dropShort(spans: ChordSpan[], min: number): ChordSpan[] {
  const out = spans.map((s) => ({ ...s }));
  for (let i = 0; i < out.length; i++) {
    const s = out[i]!;
    if (s.end - s.start >= min || out.length < 2) continue;
    const prev = out[i - 1];
    const next = out[i + 1];
    const into = !prev
      ? next!
      : !next
        ? prev
        : prev.end - prev.start >= next.end - next.start
          ? prev
          : next;
    into.start = Math.min(into.start, s.start);
    into.end = Math.max(into.end, s.end);
    out.splice(i, 1);
    i--;
  }
  return out;
}

/** The span playing at `t` (index), or -1. */
export function spanAt(spans: ChordSpan[], t: number): number {
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = spans[mid]!;
    if (t < s.start) hi = mid - 1;
    else if (t >= s.end) lo = mid + 1;
    else return mid;
  }
  return -1;
}

/** The song's chords with how long each plays (seconds), most played first. */
export function chordUsage(spans: ChordSpan[]): { chord: ChordId; seconds: number }[] {
  const m = new Map<ChordId, number>();
  for (const s of spans) if (s.chord >= 0) m.set(s.chord, (m.get(s.chord) ?? 0) + s.end - s.start);
  return [...m]
    .map(([chord, seconds]) => ({ chord, seconds }))
    .sort((a, b) => b.seconds - a.seconds);
}
