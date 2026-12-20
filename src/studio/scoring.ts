import type { MelodyNote } from '../db/repos/studio';
import { hzToMidi, type KaraokeLine, lineAt } from './melody';

/** Distance in semitones ignoring octaves (-6..6]: singing an octave lower is still on pitch. */
export function pitchDistance(midi: number, target: number): number {
  let d = (midi - target) % 12;
  if (d > 6) d -= 12;
  if (d <= -6) d += 12;
  return d || 0;
}

/** The melody note sounding at `t`, or null. */
export function noteAt(melody: MelodyNote[], t: number): MelodyNote | null {
  let lo = 0;
  let hi = melody.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const n = melody[mid]!;
    if (t < n[0]) hi = mid - 1;
    else if (t >= n[1]) lo = mid + 1;
    else return n;
  }
  return null;
}

/**
 * Notes checker: fed with the live pitch ~30 times a second, it counts how much of the melody
 * you sang on pitch. Scores are lenient: breaths and consonants mean 100% coverage isn't expected.
 */
export class ScoreKeeper {
  private hit = 0;
  private total = 0;
  private perLine: { hit: number; total: number }[];

  constructor(
    private readonly melody: MelodyNote[],
    private readonly lines: KaraokeLine[],
    /** Semitones either side counted as on pitch. */
    private readonly tolerance = 1,
  ) {
    this.perLine = lines.map(() => ({ hit: 0, total: 0 }));
  }

  /** Returns true/false for on/off pitch, or null when there's no note to sing at `t`. */
  add(t: number, hz: number, key: number): boolean | null {
    const note = noteAt(this.melody, t);
    if (!note) return null;
    const on = hz > 0 && Math.abs(pitchDistance(hzToMidi(hz), note[2] + key)) <= this.tolerance;
    this.total++;
    if (on) this.hit++;
    const li = lineAt(this.lines, t);
    const line = li >= 0 ? this.perLine[li] : undefined;
    if (line && t <= this.lines[li]!.end + 0.5) {
      line.total++;
      if (on) line.hit++;
    }
    return on;
  }

  private static grade(hit: number, total: number): number {
    return total ? Math.round(100 * Math.min(1, hit / (total * 0.8))) : 0;
  }

  get score(): number {
    return ScoreKeeper.grade(this.hit, this.total);
  }

  /** Per lyric line (0..100), null for lines without notes. */
  lineScores(): (number | null)[] {
    return this.perLine.map((l) => (l.total >= 5 ? ScoreKeeper.grade(l.hit, l.total) : null));
  }

  reset(): void {
    this.hit = 0;
    this.total = 0;
    this.perLine = this.lines.map(() => ({ hit: 0, total: 0 }));
  }
}

/** Stars (0..5) for a score. */
export const stars = (score: number) =>
  score >= 90 ? 5 : score >= 75 ? 4 : score >= 55 ? 3 : score >= 35 ? 2 : score > 0 ? 1 : 0;
