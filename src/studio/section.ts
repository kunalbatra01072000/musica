import type { KaraokeLine } from './melody';

/** The part of the song a take records (and practice plays up to), in seconds. */
export interface Section {
  start: number;
  end: number;
}

/** Intros/endings at least this long (s) count as "long" and are skipped by default. */
export const LONG_GAP = 10;
/** Music kept before the first and after the last sung line (s). */
export const LEAD = 3;
const MIN_SECTION = 4;

export const wholeSong = (duration: number): Section => ({ start: 0, end: duration });

export const isWholeSong = (s: Section, duration: number) => s.start <= 0.5 && s.end >= duration - 0.5;

/** When the singing starts, if there's a long instrumental intro to skip (else null). */
export function longIntroEnd(lines: KaraokeLine[]): number | null {
  const first = lines[0]?.start;
  return first !== undefined && first >= LONG_GAP ? first : null;
}

/** When the singing ends, if a long instrumental ending follows (else null). */
export function longOutroStart(lines: KaraokeLine[], duration: number): number | null {
  const last = lines[lines.length - 1]?.end;
  return last !== undefined && duration - last >= LONG_GAP ? last : null;
}

/** Default part to record: long instrumental intros and endings are left out. */
export function defaultSection(lines: KaraokeLine[], duration: number): Section {
  const intro = longIntroEnd(lines);
  const outro = longOutroStart(lines, duration);
  return {
    start: intro !== null ? Math.max(0, intro - LEAD) : 0,
    end: outro !== null ? Math.min(duration, outro + LEAD) : duration,
  };
}

/** The section starting just before a lyric line (the end moves to the song's end if needed). */
export function startAtLine(s: Section, line: KaraokeLine, duration: number): Section {
  const start = Math.max(0, line.start - 1);
  return { start, end: s.end - start >= MIN_SECTION ? s.end : duration };
}

/** The section ending just after a lyric line (the start moves to the beginning if needed). */
export function endAtLine(s: Section, line: KaraokeLine, duration: number): Section {
  const end = Math.min(duration, line.end + 1.5);
  return { start: end - s.start >= MIN_SECTION ? s.start : 0, end };
}

/** `s` kept within `limit` (all of `limit` when too little of `s` is left). */
export function clampSection(s: Section, limit: Section): Section {
  const start = Math.max(s.start, limit.start);
  const end = Math.min(s.end, limit.end);
  return end - start >= MIN_SECTION ? { start, end } : { ...limit };
}

/** Lines sung within `limit` (with a little slack at the edges). */
export const linesWithin = <T extends KaraokeLine>(lines: T[], limit: Section): T[] =>
  lines.filter((l) => l.start >= limit.start - 1 && l.end <= limit.end + 1);
