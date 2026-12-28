/**
 * A strumming pattern to suggest for a song. Strum direction can't be heard in a mixed song, so
 * this matches where the accents fall on an eighth-note grid to a few common patterns (on-beat
 * strums down, off-beat strums up, the usual teaching convention) and says how sure it is.
 */

export interface StrumPattern {
  id: string;
  /** Eight eighth-note slots in a 4/4 bar: 'D', 'U' or '-' (no strum). */
  slots: string[];
}

export const PATTERNS: StrumPattern[] = [
  { id: 'quarters', slots: ['D', '-', 'D', '-', 'D', '-', 'D', '-'] },
  { id: 'folk', slots: ['D', '-', 'D', 'U', '-', 'U', 'D', 'U'] },
  { id: 'pop', slots: ['D', '-', 'D', 'U', 'D', 'U', 'D', 'U'] },
  { id: 'eighths', slots: ['D', 'U', 'D', 'U', 'D', 'U', 'D', 'U'] },
  { id: 'offbeat', slots: ['-', 'U', '-', 'U', '-', 'U', '-', 'U'] },
];

export type Confidence = 'high' | 'medium' | 'low';

export interface StrumSuggestion {
  pattern: StrumPattern;
  confidence: Confidence;
  /** Matched to the song's accents (false: only suggested from the tempo). */
  fromSong: boolean;
}

/** A pattern that suits the tempo (used when the accents don't say clearly). */
export function patternForTempo(bpm: number): StrumPattern {
  const id = bpm >= 140 ? 'quarters' : bpm < 75 ? 'eighths' : 'folk';
  return PATTERNS.find((p) => p.id === id)!;
}

const corr = (a: number[], b: number[]) => {
  const n = a.length;
  const ma = a.reduce((s, x) => s + x, 0) / n;
  const mb = b.reduce((s, x) => s + x, 0) / n;
  let cov = 0;
  let va = 0;
  let vb = 0;
  for (let i = 0; i < n; i++) {
    cov += (a[i]! - ma) * (b[i]! - mb);
    va += (a[i]! - ma) ** 2;
    vb += (b[i]! - mb) ** 2;
  }
  return va && vb ? cov / Math.sqrt(va * vb) : 0;
};

/**
 * Accent strength per eighth-note slot (8 per bar, 0..1), averaged over the bars: the onset
 * envelope's peak within a few frames of each slot.
 */
export function accentProfile(onset: Float32Array, fps: number, bars: number[]): number[] | null {
  const prof = new Array<number>(8).fill(0);
  let used = 0;
  for (let i = 0; i + 1 < bars.length; i++) {
    const a = bars[i]!;
    const len = bars[i + 1]! - a;
    if (len < 1 || len > 6) continue;
    const vals: number[] = [];
    for (let k = 0; k < 8; k++) {
      const c = Math.round((a + (k * len) / 8) * fps);
      let m = 0;
      for (let f = c - 2; f <= c + 2; f++) if (f >= 0 && f < onset.length) m = Math.max(m, onset[f]!);
      vals.push(m);
    }
    const mx = Math.max(...vals);
    if (mx <= 0) continue;
    vals.forEach((v, k) => (prof[k] = prof[k]! + v / mx));
    used++;
  }
  return used >= 4 ? prof.map((v) => v / used) : null;
}

/** The pattern whose strums best match the accents, with an honest confidence. */
export function suggestStrum(
  profile: number[] | null,
  bpm: number,
  steadyBeats: boolean,
): StrumSuggestion {
  const fallback = { pattern: patternForTempo(bpm), confidence: 'low' as const, fromSong: false };
  if (!profile) return fallback;
  const scored = PATTERNS.map((p) => ({
    p,
    r: corr(
      profile,
      p.slots.map((s) => (s === 'D' ? 1 : s === 'U' ? 0.7 : 0)),
    ),
  })).sort((a, b) => b.r - a.r);
  const best = scored[0]!;
  const margin = best.r - scored[1]!.r;
  // Accents that barely differ across the bar (pads, dense mixes) say nothing.
  const contrast = Math.max(...profile) - Math.min(...profile);
  if (best.r < 0.5 || contrast < 0.15) return fallback;
  const confidence: Confidence =
    steadyBeats && best.r >= 0.8 && margin >= 0.1 ? 'high' : best.r >= 0.65 ? 'medium' : 'low';
  return { pattern: best.p, confidence, fromSong: true };
}

/** "D - D U - U D U" for display and the chord sheet. */
export const patternText = (p: StrumPattern) => p.slots.join(' ');
