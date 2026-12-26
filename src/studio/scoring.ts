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

/** Credit for singing `semitones` off the note (octaves ignored): full within one, some up to three. */
export function pitchCredit(semitones: number): number {
  const d = Math.abs(semitones);
  return d <= 1 ? 1 : d <= 2 ? 0.75 : d <= 3 ? 0.35 : 0;
}

/** How far back (s) a sung pitch may match a note: mic latency and singing a touch late. */
const LOOK_BACK = [0, 0.1, 0.2, 0.3];

/**
 * Notes checker: fed with the live pitch ~30 times a second, it counts how much of the melody
 * you sang near the right note. Relaxed on purpose: close notes get partial credit, a little
 * lateness is fine, and breaths and consonants mean full coverage isn't expected.
 */
export class ScoreKeeper {
  private hit = 0;
  private total = 0;
  private perLine: { hit: number; total: number }[];

  constructor(
    private readonly melody: MelodyNote[],
    private readonly lines: KaraokeLine[],
  ) {
    this.perLine = lines.map(() => ({ hit: 0, total: 0 }));
  }

  /** Returns true/false for on/off pitch, or null when there's no note to sing at `t`. */
  add(t: number, hz: number, key: number): boolean | null {
    if (!noteAt(this.melody, t)) return null;
    let credit = 0;
    if (hz > 0) {
      const midi = hzToMidi(hz);
      for (const back of LOOK_BACK) {
        const n = noteAt(this.melody, t - back);
        if (n) credit = Math.max(credit, pitchCredit(pitchDistance(midi, n[2] + key)));
        if (credit === 1) break;
      }
    }
    this.total++;
    this.hit += credit;
    const li = lineAt(this.lines, t);
    const line = li >= 0 ? this.perLine[li] : undefined;
    if (line && t <= this.lines[li]!.end + 0.5) {
      line.total++;
      line.hit += credit;
    }
    return credit >= 0.75;
  }

  /** Singing ~60% of the notes near pitch counts as a perfect score. */
  private static grade(hit: number, total: number): number {
    return total ? Math.round(100 * Math.min(1, hit / (total * 0.6))) : 0;
  }

  /** A note to sing has gone by since the start (or the last reset). */
  get started(): boolean {
    return this.total > 0;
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
  score >= 85 ? 5 : score >= 65 ? 4 : score >= 45 ? 3 : score >= 25 ? 2 : score > 0 ? 1 : 0;
