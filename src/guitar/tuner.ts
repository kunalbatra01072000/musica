/**
 * Guitar tuner: tunings, pitch detection on mic frames and a steady readout.
 *
 * Native code only streams the mic (about 24 kHz, 1024-sample hops); everything else is here
 * so it can be tested with synthesized strings.
 */

export type Tuning = { id: string; name: string; /** MIDI notes, low (6th) string first. */ notes: number[]; flats?: boolean };

export const TUNINGS: Tuning[] = [
  { id: 'standard', name: 'Standard', notes: [40, 45, 50, 55, 59, 64] },
  { id: 'drop-d', name: 'Drop D', notes: [38, 45, 50, 55, 59, 64] },
  { id: 'half-down', name: 'Half-step down', notes: [39, 44, 49, 54, 58, 63], flats: true },
  { id: 'dadgad', name: 'DADGAD', notes: [38, 45, 50, 55, 57, 62] },
  { id: 'open-g', name: 'Open G', notes: [38, 43, 50, 55, 59, 62] },
];

export const A4_DEFAULT = 440;
export const A4_MIN = 430;
export const A4_MAX = 450;
/** Within this many cents a string counts as in tune. */
export const IN_TUNE_CENTS = 3;

const SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

export const midiHz = (m: number, a4 = A4_DEFAULT) => a4 * 2 ** ((m - 69) / 12);
export const centsBetween = (hz: number, ref: number) => 1200 * Math.log2(hz / ref);

/** "E", "Eb" (letter only) and the octave, e.g. { name: 'E', octave: 2 }. */
export function noteOf(m: number, flats = false): { name: string; octave: number } {
  const r = Math.round(m);
  return { name: (flats ? FLAT : SHARP)[((r % 12) + 12) % 12]!, octave: Math.floor(r / 12) - 1 };
}

export const tuningLabel = (t: Tuning) => t.notes.map((m) => noteOf(m, t.flats).name).join(' ');

/**
 * Fundamental of one frame, or 0 when there's no clear note.
 *
 * YIN (de Cheveigné & Kawahara) on the frame halved in rate finds the period (60 Hz–1 kHz:
 * Drop D's low D is 73 Hz), then the raw difference function at full rate refines it near that
 * lag with a parabola, for about a cent of precision on the top string.
 */
export function detectPitch(x: ArrayLike<number>, rate: number): { hz: number; clarity: number } {
  const n = x.length;
  let energy = 0;
  for (let i = 0; i < n; i++) energy += x[i]! * x[i]!;
  if (Math.sqrt(energy / n) < 0.004) return { hz: 0, clarity: 0 };

  // Coarse: half rate.
  const m = n >> 1;
  const y = new Float32Array(m);
  for (let i = 0; i < m; i++) y[i] = (x[2 * i]! + x[2 * i + 1]!) * 0.5;
  const r2 = rate / 2;
  const w = m >> 1;
  const tauMin = Math.max(2, Math.floor(r2 / 1000));
  const tauMax = Math.min(w - 2, Math.ceil(r2 / 60));
  const d = new Float32Array(tauMax + 2);
  for (let tau = 1; tau <= tauMax + 1; tau++) {
    let s = 0;
    for (let j = 0; j < w; j++) {
      const v = y[j]! - y[j + tau]!;
      s += v * v;
    }
    d[tau] = s;
  }
  const cm = new Float32Array(tauMax + 2).fill(1);
  let run = 0;
  for (let tau = 1; tau <= tauMax + 1; tau++) {
    run += d[tau]!;
    cm[tau] = run > 0 ? (d[tau]! * tau) / run : 1;
  }
  let best = -1;
  for (let tau = tauMin; tau <= tauMax; tau++) {
    if (cm[tau]! < 0.2) {
      while (tau + 1 <= tauMax && cm[tau + 1]! < cm[tau]!) tau++;
      best = tau;
      break;
    }
  }
  if (best < 0) {
    let lo = 1;
    for (let tau = tauMin; tau <= tauMax; tau++)
      if (cm[tau]! < lo) {
        lo = cm[tau]!;
        best = tau;
      }
    if (lo > 0.35) return { hz: 0, clarity: 0 };
  }
  const clarity = 1 - cm[best]!;

  // Fine: full rate, a few percent either side of the coarse lag.
  const t0 = best * 2;
  const lo = Math.max(2, Math.floor(t0 * 0.96) - 2);
  const hi = Math.ceil(t0 * 1.04) + 2;
  const wf = n - hi - 2;
  if (wf < hi) return { hz: r2 / best, clarity };
  const df = new Float64Array(hi + 2);
  let bt = lo;
  for (let tau = lo - 1; tau <= hi + 1; tau++) {
    let s = 0;
    for (let j = 0; j < wf; j++) {
      const v = x[j]! - x[j + tau]!;
      s += v * v;
    }
    df[tau] = s;
  }
  for (let tau = lo; tau <= hi; tau++) if (df[tau]! < df[bt]!) bt = tau;
  const a = df[bt - 1]!;
  const b = df[bt]!;
  const c = df[bt + 1]!;
  const den = a + c - 2 * b;
  const shift = den > 0 ? Math.max(-1, Math.min(1, (a - c) / (2 * den))) : 0;
  return { hz: rate / (bt + shift), clarity };
}

export type TunerReading = {
  /** String index (0 = low 6th string) being tuned, or -1 while listening. */
  string: number;
  /** Detected pitch, Hz (0 when nothing clear). */
  hz: number;
  /** Offset from the string's target, smoothed for the needle. */
  cents: number;
  inTune: boolean;
  /** True on the frame the string first holds in tune (for the haptic tap). */
  justLocked: boolean;
};

export type TunerState = TunerReading & { recent: number[]; held: number; armed: boolean; misses: number };

export const tunerStart = (): TunerState => ({
  string: -1,
  hz: 0,
  cents: 0,
  inTune: false,
  justLocked: false,
  recent: [],
  held: 0,
  armed: true,
  misses: 0,
});

/** Which string a pitch is closest to (by cents), sticking with `current` unless another is clearly closer. */
export function nearestString(hz: number, t: Tuning, a4: number, current = -1): number {
  let best = 0;
  let bestAbs = Infinity;
  t.notes.forEach((m, i) => {
    const c = Math.abs(centsBetween(hz, midiHz(m, a4)));
    if (c < bestAbs) {
      bestAbs = c;
      best = i;
    }
  });
  if (current >= 0 && current !== best) {
    const cur = Math.abs(centsBetween(hz, midiHz(t.notes[current]!, a4)));
    if (cur < bestAbs + 40) return current;
  }
  return best;
}

/**
 * One frame's pitch into the readout: a median of the last five pitches (so a stray octave or a
 * pluck's attack doesn't jump the needle), eased for display, with "in tune" once it holds within
 * ±3 cents for three frames (~130 ms). `manual` pins the string instead of auto-detecting it.
 */
export function tunerStep(
  s: TunerState,
  hz: number,
  opts: { tuning: Tuning; a4: number; manual: number | null },
): TunerState {
  if (hz <= 0) {
    const misses = s.misses + 1;
    // A short gap (between frames of a decaying string) keeps the reading.
    if (misses < 6) return { ...s, misses, justLocked: false };
    return { ...tunerStart(), string: opts.manual ?? -1, armed: true };
  }
  const recent = [...s.recent, hz].slice(-5);
  const med = [...recent].sort((a, b) => a - b)[recent.length >> 1]!;
  const string = opts.manual ?? nearestString(med, opts.tuning, opts.a4, s.string);
  const raw = centsBetween(med, midiHz(opts.tuning.notes[string]!, opts.a4));
  const changed = string !== s.string;
  const cents = changed || s.recent.length === 0 ? raw : s.cents + (raw - s.cents) * 0.45;
  const within = Math.abs(raw) <= IN_TUNE_CENTS;
  const held = within && !changed ? s.held + 1 : within ? 1 : 0;
  const inTune = held >= 3;
  // One tap per lock; it re-arms once the string drifts off (or another string is played).
  const armed = changed || Math.abs(raw) > 2 * IN_TUNE_CENTS ? true : s.armed;
  const justLocked = inTune && armed;
  return {
    string,
    hz: med,
    cents,
    inTune,
    justLocked,
    recent,
    held,
    armed: justLocked ? false : armed,
    misses: 0,
  };
}

/** Collects mic hops into overlapping analysis frames (2048 samples, hop 1024). */
export class FrameBuffer {
  private buf: Float32Array;
  private filled = 0;
  constructor(readonly size = 2048) {
    this.buf = new Float32Array(size);
  }
  /** Adds a hop; returns the latest full frame, or null until there's one. */
  push(hop: ArrayLike<number>): Float32Array | null {
    const k = Math.min(hop.length, this.size);
    this.buf.copyWithin(0, k);
    for (let i = 0; i < k; i++) this.buf[this.size - k + i] = hop[hop.length - k + i]!;
    this.filled = Math.min(this.size, this.filled + k);
    return this.filled >= this.size ? this.buf : null;
  }
  reset() {
    this.filled = 0;
  }
}
