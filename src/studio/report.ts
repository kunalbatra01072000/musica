import type { KaraokeLine } from './melody';

/** What a take's summary shows besides the score: how each line went and how you sang. */
export interface TakeReport {
  /** Per lyric line, 0..100 (null: nothing to score on it). */
  lines: (number | null)[];
  /** The best sung line (index), when there's a clear one. */
  best: number | null;
  /** Up to three lines that need work (index), weakest first. */
  weakest: number[];
  /** Share of the notes sung on pitch, 0..100. */
  onPitch: number | null;
  /** Lowest and highest notes you sang (MIDI). */
  range: [number, number] | null;
  /** How you came in on lines: early or late by about this much (ms; negative = early). */
  timingMs: number | null;
}

/** Below this a line "needs work". */
export const WEAK_LINE = 60;

/** What a singer's pitches and line entries add up to (gathered by ScoreKeeper). */
export interface SungStats {
  /** Notes-to-sing frames, and those on pitch. */
  frames: number;
  onPitchFrames: number;
  /** Voiced MIDI pitches heard while there was a note to sing. */
  pitches: number[];
  /** Per line: when you started singing it, relative to its start (s). */
  entries: number[];
}

const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

/** "A3", "C♯5" for a MIDI note. */
export function noteName(midi: number): string {
  const m = Math.round(midi);
  return `${NAMES[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;
}

const percentile = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)))]!;

/** The lines of a take worth practising, weakest first (at most `max`). */
export function weakestLines(lines: (number | null)[], max = 3): number[] {
  return lines
    .map((s, i) => ({ s, i }))
    .filter((x): x is { s: number; i: number } => x.s !== null && x.s >= 0 && x.s < WEAK_LINE)
    .sort((a, b) => a.s - b.s || a.i - b.i)
    .slice(0, max)
    .map((x) => x.i);
}

/** The best line, if it stands out (scored well, and there's more than one line). */
export function bestLine(lines: (number | null)[]): number | null {
  let best: number | null = null;
  let scored = 0;
  lines.forEach((s, i) => {
    if (s === null || s < 0) return;
    scored++;
    if (best === null || s > lines[best]!) best = i;
  });
  return best !== null && scored > 1 && lines[best]! >= 70 ? best : null;
}

/** Builds the report from per-line scores (saved recordings) and, for a fresh take, sung stats. */
export function takeReport(lines: (number | null)[], stats?: SungStats | null): TakeReport {
  let range: [number, number] | null = null;
  if (stats && stats.pitches.length >= 10) {
    // The extremes, minus stray blips (a cough, a squeak).
    const sorted = [...stats.pitches].sort((a, b) => a - b);
    range = [Math.round(percentile(sorted, 0.03)), Math.round(percentile(sorted, 0.97))];
  }
  let timingMs: number | null = null;
  if (stats && stats.entries.length >= 3) {
    const sorted = [...stats.entries].sort((a, b) => a - b);
    timingMs = Math.round(percentile(sorted, 0.5) * 1000);
  }
  return {
    lines,
    best: bestLine(lines),
    weakest: weakestLines(lines),
    onPitch: stats && stats.frames >= 30 ? Math.round((100 * stats.onPitchFrames) / stats.frames) : null,
    range,
    timingMs,
  };
}

/** "On time", "A little early (0.2 s)", "Late (0.4 s)". */
export function timingText(ms: number | null): string | null {
  if (ms === null) return null;
  const s = `${(Math.abs(ms) / 1000).toFixed(1)} s`;
  // The live pitch arrives a little late itself, so "late" has more slack than "early".
  if (ms < -350) return `Early (${s})`;
  if (ms < -150) return `A little early (${s})`;
  if (ms > 500) return `Late (${s})`;
  if (ms > 300) return `A little late (${s})`;
  return 'On time';
}

/** Colour band of a line's score for the strip. */
export const lineBand = (s: number | null): 'good' | 'ok' | 'weak' | 'none' =>
  s === null || s < 0 ? 'none' : s >= 75 ? 'good' : s >= WEAK_LINE ? 'ok' : 'weak';

/** Per-line scores of a saved recording (stored with -1 for lines without notes). */
export const savedLineScores = (stored: number[] | null): (number | null)[] =>
  (stored ?? []).map((s) => (s < 0 ? null : s));

/** First word of a line, to label it briefly. */
export const lineSnippet = (line: KaraokeLine | undefined, words = 5): string =>
  line ? line.words.slice(0, words).map((w) => w.text).join(' ') + (line.words.length > words ? '…' : '') : '';
