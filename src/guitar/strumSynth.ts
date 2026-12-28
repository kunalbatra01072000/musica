/**
 * A guitar strum backing, synthesized: each stroke of the bar-by-bar pattern plucks the chord's
 * shape string by string (down: low to high; up: the top four, high to low) with Karplus-Strong
 * plucked strings. No samples; a few seconds of work for a whole song.
 */
import { type ChordId, NO_CHORD } from './chords';
import type { StrumBar } from './practice';
import { shapeWithCapo } from './shapes';

/** Standard tuning, low E first (MIDI). */
const OPEN = [40, 45, 50, 55, 59, 64];
export const STRUM_RATE = 44100;
/** The strings are simulated at half rate, then interpolated up. */
const SIM_RATE = STRUM_RATE / 2;

export interface Pluck {
  t: number;
  string: number;
  /** MIDI note, or -1 to damp the string (muted in the new shape). */
  midi: number;
  amp: number;
}

/** MIDI per string (null: not played) for a sounding chord, as the shape with the capo. */
export function voicing(chord: ChordId, capo: number): (number | null)[] {
  if (chord < 0) return OPEN.map(() => null);
  const s = shapeWithCapo(chord, capo);
  return s.frets.map((f, i) => (f < 0 ? null : OPEN[i]! + capo + f));
}

/** Every pluck of the strum, in time order. */
export function strumPlucks(bars: StrumBar[], capo: number): Pluck[] {
  const out: Pluck[] = [];
  const cache = new Map<ChordId, (number | null)[]>();
  let last: ChordId = NO_CHORD;
  for (const bar of bars)
    for (const [k, s] of bar.slots.entries()) {
      if (s.stroke === '-' || s.chord === NO_CHORD) continue;
      let v = cache.get(s.chord);
      if (!v) cache.set(s.chord, (v = voicing(s.chord, capo)));
      const down = s.stroke === 'D';
      const order = down ? [0, 1, 2, 3, 4, 5] : [5, 4, 3, 2];
      const amp = (down ? 0.9 : 0.55) * (k === 0 ? 1.1 : 1);
      // A new shape stops the strings it doesn't use.
      if (s.chord !== last) v.forEach((m, i) => m === null && out.push({ t: s.t, string: i, midi: -1, amp: 0 }));
      last = s.chord;
      let j = 0;
      for (const i of order) {
        const m = v[i];
        if (m == null) continue;
        out.push({ t: s.t + j * (down ? 0.011 : 0.008), string: i, midi: m, amp });
        j++;
      }
    }
  return out.sort((a, b) => a.t - b.t);
}

/** Renders plucks in chunks (so the screen stays responsive) to mono 16-bit at 44.1 kHz. */
export class StrumRenderer {
  private readonly sim: Float32Array;
  private readonly bufs: Float32Array[] = [];
  private readonly len = new Int32Array(6);
  private readonly pos = new Int32Array(6);
  private readonly decay = new Float32Array(6);
  private readonly on = new Uint8Array(6);
  private next = 0;
  private done = 0;
  private seed = 12345;
  readonly total: number;

  constructor(
    private readonly plucks: Pluck[],
    duration: number,
  ) {
    this.total = Math.ceil(duration * SIM_RATE);
    this.sim = new Float32Array(this.total + 1);
    for (let i = 0; i < 6; i++) this.bufs.push(new Float32Array(Math.ceil(SIM_RATE / 60) + 2));
  }

  private rnd() {
    this.seed = (this.seed * 1103515245 + 12345) & 0x7fffffff;
    return this.seed / 0x3fffffff - 1;
  }

  private pluck(p: Pluck) {
    const i = p.string;
    if (p.midi < 0) {
      this.on[i] = 0;
      return;
    }
    const f = 440 * 2 ** ((p.midi - 69) / 12);
    // The averaging filter adds half a sample of delay.
    const n = Math.max(2, Math.round(SIM_RATE / f - 0.5));
    const b = this.bufs[i]!;
    let lp = 0;
    for (let k = 0; k < n; k++) {
      lp = lp * 0.5 + this.rnd() * 0.5;
      b[k] = lp * p.amp;
    }
    this.len[i] = n;
    this.pos[i] = 0;
    // Lower strings ring longer.
    this.decay[i] = 0.9965 + Math.min(0.003, (82 / f) * 0.003);
    this.on[i] = 1;
  }

  /** Renders up to `n` more samples; returns progress 0..1. */
  step(n = SIM_RATE * 4): number {
    const end = Math.min(this.total, this.done + n);
    const { sim, plucks, bufs, len, pos, decay, on } = this;
    for (let s = this.done; s < end; s++) {
      const t = s / SIM_RATE;
      while (this.next < plucks.length && plucks[this.next]!.t <= t) this.pluck(plucks[this.next++]!);
      let v = 0;
      for (let i = 0; i < 6; i++) {
        if (!on[i]) continue;
        const b = bufs[i]!;
        const L = len[i]!;
        const p = pos[i]!;
        const y = b[p]!;
        const q = p + 1 === L ? 0 : p + 1;
        b[p] = (y + b[q]!) * 0.5 * decay[i]!;
        pos[i] = q;
        v += y;
      }
      sim[s] = v;
    }
    this.done = end;
    return this.total ? end / this.total : 1;
  }

  get finished() {
    return this.done >= this.total;
  }

  /** The rendered audio as 16-bit samples at 44.1 kHz (soft-limited). */
  samples(): Int16Array {
    const out = new Int16Array(this.total * 2);
    const { sim } = this;
    for (let s = 0; s < this.total; s++) {
      const a = sim[s]!;
      const b = sim[s + 1] ?? a;
      for (let h = 0; h < 2; h++) {
        const x = (h ? (a + b) * 0.5 : a) * 0.35;
        const y = x / (1 + Math.abs(x));
        out[2 * s + h] = Math.round(y * 32000);
      }
    }
    return out;
  }
}

/** A mono 16-bit WAV file. */
export function wavBytes(pcm: Int16Array, rate = STRUM_RATE): Uint8Array {
  const out = new Uint8Array(44 + pcm.length * 2);
  const v = new DataView(out.buffer);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + pcm.length * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, pcm.length * 2, true);
  new Int16Array(out.buffer, 44).set(pcm);
  return out;
}
