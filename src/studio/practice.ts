import type { KaraokeLine } from './melody';
import type { Section } from './section';

/**
 * Practice loops: a line (or a run of lines) plays over and over, after a count-in. With several
 * loops (e.g. "Practice these" on a take's weakest lines) each one gets a few passes, then the
 * next one comes up.
 */
export interface Practice {
  /** Runs of lines to loop, as [first, last] line indexes. */
  ranges: [number, number][];
  /** The range playing now. */
  at: number;
  /** Passes of it finished so far. */
  pass: number;
  /** "Learn it": the guide singer is loud on the first pass and fades out pass by pass. */
  learn: boolean;
  /** A 3-2-1 count-in before each pass. */
  countIn: boolean;
}

/** Passes of each loop before moving to the next (when there are several). */
export const PASSES_PER_LOOP = 3;
/** Music before the line (s), so you hear it coming in. */
export const LOOP_LEAD = 1.5;
/** Music after the line (s), so its last word isn't cut off. */
export const LOOP_TAIL = 0.8;

export function newPractice(ranges: [number, number][], learn = false, countIn = true): Practice {
  return { ranges, at: 0, pass: 0, learn, countIn };
}

/** Song stretch the loop plays for the range playing now. */
export function loopSpan(p: Practice, lines: KaraokeLine[], duration: number): Section | null {
  const r = p.ranges[p.at];
  const first = r && lines[r[0]];
  const last = r && lines[r[1]];
  if (!first || !last) return null;
  return {
    start: Math.max(0, first.start - LOOP_LEAD),
    end: Math.min(duration || Infinity, last.end + LOOP_TAIL),
  };
}

/** After a pass: the next pass, or the next loop once this one has had its passes. */
export function nextPass(p: Practice): Practice {
  const pass = p.pass + 1;
  if (p.ranges.length > 1 && pass >= PASSES_PER_LOOP)
    return { ...p, at: (p.at + 1) % p.ranges.length, pass: 0 };
  return { ...p, pass };
}

/**
 * Guide vocal level for a pass: in learn mode the singer starts loud and fades over three passes
 * (then it's you alone), otherwise your own level.
 */
export function practiceGuide(p: Practice, base: number): number {
  if (!p.learn) return base;
  const steps = [0.9, 0.5, 0.2];
  return p.pass < steps.length ? Math.max(base, steps[p.pass]!) : 0;
}

/** True once playback crosses the loop's end (one tick before, one after). */
export const crossedEnd = (before: number, now: number, loop: Section) =>
  before < loop.end && now >= loop.end && now - before < 1.5;

/** Line indexes in a loop, e.g. "Line 4" or "Lines 4–7" (1-based). */
export function rangeLabel(r: [number, number]): string {
  return r[0] === r[1] ? `Line ${r[0] + 1}` : `Lines ${r[0] + 1}–${r[1] + 1}`;
}

/** Joins adjacent or overlapping line runs into one (for "Practice these"). */
export function mergeRanges(lines: number[]): [number, number][] {
  const sorted = [...new Set(lines)].sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (const i of sorted) {
    const last = out[out.length - 1];
    if (last && i === last[1] + 1) last[1] = i;
    else out.push([i, i]);
  }
  return out;
}
