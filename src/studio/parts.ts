import { openDb } from '../db/client';
import { getSetting, setSetting } from '../db/repos/settings';
import type { KaraokeLine } from './melody';

/**
 * Duets: each lyric line belongs to part A, part B or both. You sing one part (the other part's
 * lines show on the other side, with the guide singer up); "Sing the other part" then layers the
 * other voice over your take. Parts are kept per song (by line start time, so they survive
 * re-timed words) in settings.
 */
export type Part = 'A' | 'B' | 'both';
export type Singing = 'A' | 'B' | null;

const key = (trackId: number) => `studio.parts.${trackId}`;
const recKey = (recordingId: number) => `studio.recPart.${recordingId}`;
const at = (l: KaraokeLine) => (Math.round(l.start * 10) / 10).toFixed(1);

/** Line parts from what's stored (lines not marked are sung by both). */
export function partsFor(lines: KaraokeLine[], stored: Record<string, Part> | null): Part[] {
  return lines.map((l) => stored?.[at(l)] ?? 'both');
}

/** Parts as stored: only lines that aren't "both". */
export function storedParts(lines: KaraokeLine[], parts: Part[]): Record<string, Part> {
  const out: Record<string, Part> = {};
  lines.forEach((l, i) => {
    const p = parts[i];
    if (p && p !== 'both') out[at(l)] = p;
  });
  return out;
}

/** A song has a duet when some line is A and some line is B. */
export const isDuet = (parts: Part[]) => parts.includes('A') && parts.includes('B');

/**
 * "Alternate verses": verses are runs of lines split at the longer pauses (at least 2.5 s, or
 * clearly longer than the usual gap between lines); A sings the first, B the next, and so on.
 * Without such pauses, the lines alternate in pairs.
 */
export function alternateVerses(lines: KaraokeLine[]): Part[] {
  if (lines.length < 2) return lines.map(() => 'A');
  const gaps = lines.slice(1).map((l, i) => l.start - lines[i]!.end);
  const sorted = [...gaps].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)]!;
  const isBreak = (g: number) => g >= Math.max(2.5, median * 2.5);
  if (!gaps.some(isBreak)) return lines.map((_, i) => (Math.floor(i / 2) % 2 ? 'B' : 'A'));
  let verse = 0;
  return lines.map((_, i) => {
    if (i > 0 && isBreak(gaps[i - 1]!)) verse++;
    return verse % 2 ? 'B' : 'A';
  });
}

/** Lines you sing for the part you chose (all of them when you're not singing a part). */
export const sungBy = (part: Part, singing: Singing) =>
  singing === null || part === 'both' || part === singing;

export const otherPart = (p: 'A' | 'B'): 'A' | 'B' => (p === 'A' ? 'B' : 'A');

/** Guide level while the other part's line plays: the original singer carries it. */
export const OTHER_PART_GUIDE = 0.8;

export async function loadParts(trackId: number): Promise<Record<string, Part> | null> {
  return getSetting<Record<string, Part> | null>(await openDb(), key(trackId), null);
}

export async function saveParts(trackId: number, stored: Record<string, Part>): Promise<void> {
  await setSetting(await openDb(), key(trackId), Object.keys(stored).length ? stored : null);
}

/** The part a recording was sung as (null: the whole song). */
export async function recordingPart(recordingId: number): Promise<'A' | 'B' | null> {
  return getSetting<'A' | 'B' | null>(await openDb(), recKey(recordingId), null);
}

export async function setRecordingPart(recordingId: number, part: 'A' | 'B' | null): Promise<void> {
  await setSetting(await openDb(), recKey(recordingId), part);
}
