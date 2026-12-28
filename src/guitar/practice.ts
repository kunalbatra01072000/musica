/**
 * Practising: simpler chord charts for beginners, and the strumming pattern laid out bar by bar
 * so a chord change always starts a pattern (never lands in the middle of one).
 */
import type { KaraokeLine } from '../studio/melody';
import { type ChordId, type ChordSpan, NO_CHORD, spanAt } from './chords';
import type { StrumPattern } from './strum';

export type Simplify = 'beginner' | 'normal' | 'full';

export const SIMPLIFY_LABEL: Record<Simplify, string> = {
  beginner: 'Beginner',
  normal: 'Normal',
  full: 'Every change',
};

const overlap = (s: ChordSpan, a: number, b: number) => Math.max(0, Math.min(s.end, b) - Math.max(s.start, a));

/** The chord that sounds most of [a, b), and its share (no-chord only if nothing else is there much). */
function dominant(spans: ChordSpan[], a: number, b: number): { chord: ChordId; share: number } {
  const time = new Map<ChordId, number>();
  for (const s of spans) {
    if (s.end <= a) continue;
    if (s.start >= b) break;
    time.set(s.chord, (time.get(s.chord) ?? 0) + overlap(s, a, b));
  }
  const len = b - a || 1;
  let best = NO_CHORD;
  let bestT = -1;
  let bestPlayed = NO_CHORD;
  let playedT = 0;
  for (const [c, t] of time) {
    if (t > bestT) [best, bestT] = [c, t];
    if (c !== NO_CHORD && t > playedT) [bestPlayed, playedT] = [c, t];
  }
  // A cell that's partly silent still gets its chord.
  if (best === NO_CHORD && playedT >= 0.3 * len) return { chord: bestPlayed, share: playedT / len };
  return { chord: best, share: Math.max(0, bestT) / len };
}

/** Where the bar is split in half (beat 3), from the beat grid when it has one. */
function halfBar(a: number, b: number, beats: number[]): number {
  const inBar = beats.filter((t) => t >= a - 0.02 && t < b - 0.02);
  return inBar.length === 4 ? inBar[2]! : (a + b) / 2;
}

/**
 * A chart that's easier to play. `beginner`: one chord per bar (the one sounding most of it), so
 * changes only come on the downbeat, where a strumming pattern starts. `normal`: at most two per
 * bar, on beats 1 and 3. Both drop passing chords (a weak bar between two of the same chord) and
 * join repeats. `full` keeps every change the analysis found.
 */
export function simplifyChords(
  spans: ChordSpan[],
  bars: number[],
  beats: number[],
  level: Simplify,
): ChordSpan[] {
  if (level === 'full' || bars.length < 2 || !spans.length) return spans;
  const end = spans[spans.length - 1]!.end;
  const barLen = bars[1]! - bars[0]!;
  const edges: number[] = [];
  if (bars[0]! > 0.05) edges.push(0);
  for (let i = 0; i < bars.length; i++) {
    const a = bars[i]!;
    if (a >= end - 0.05) break;
    edges.push(a);
    if (level === 'normal') {
      const b = bars[i + 1] ?? a + barLen;
      const mid = halfBar(a, b, beats);
      if (mid < end - 0.05) edges.push(mid);
    }
  }
  edges.push(end);
  const cells = edges.slice(0, -1).map((a, i) => ({ a, b: edges[i + 1]!, ...dominant(spans, a, edges[i + 1]!) }));
  // Passing chords: a weakly held cell between two cells of the same chord takes theirs.
  for (let i = 1; i + 1 < cells.length; i++) {
    const p = cells[i - 1]!;
    const n = cells[i + 1]!;
    const c = cells[i]!;
    if (p.chord === n.chord && c.chord !== p.chord && c.share < 0.6) c.chord = p.chord;
  }
  const out: ChordSpan[] = [];
  for (const c of cells) {
    const last = out[out.length - 1];
    if (last && last.chord === c.chord) last.end = c.b;
    else out.push({ start: c.a, end: c.b, chord: c.chord });
  }
  return out;
}

export type Stroke = 'D' | 'U' | '-';

export interface StrumSlot {
  /** Seconds. */
  t: number;
  stroke: Stroke;
  chord: ChordId;
  /** A chord starts here (the bar's first slot, or a change): label it. */
  label: boolean;
}

export interface StrumBar {
  start: number;
  end: number;
  /** Eight eighth-note slots. */
  slots: StrumSlot[];
}

/** Eighth-note times in a bar, from its beats when the grid has four of them. */
function eighths(a: number, b: number, beats: number[]): number[] {
  const inBar = beats.filter((t) => t >= a - 0.02 && t < b - 0.02);
  const qs = inBar.length === 4 ? inBar : [0, 1, 2, 3].map((k) => a + ((b - a) * k) / 4);
  const out: number[] = [];
  qs.forEach((q, k) => {
    const next = qs[k + 1] ?? b;
    out.push(q, (q + next) / 2);
  });
  return out;
}

/**
 * The strumming pattern bar by bar with the chord on every stroke. Each chord change starts the
 * pattern again from its first stroke (a down-strum on the new chord), so a chord that lasts half
 * a bar gets the first half of the pattern, and one that lasts a beat gets a single strum held.
 */
export function strumBars(spans: ChordSpan[], bars: number[], beats: number[], pattern: StrumPattern): StrumBar[] {
  const out: StrumBar[] = [];
  if (bars.length < 1) return out;
  const barLen = bars.length > 1 ? bars[1]! - bars[0]! : 2;
  const songEnd = spans.length ? spans[spans.length - 1]!.end : bars[bars.length - 1]! + barLen;
  let prev: ChordId | undefined;
  for (let i = 0; i < bars.length; i++) {
    const a = bars[i]!;
    if (a >= songEnd - 0.05) break;
    const b = bars[i + 1] ?? Math.min(songEnd, a + barLen);
    let segStart = 0;
    const slots = eighths(a, b, beats).map((t, k): StrumSlot => {
      const at = spanAt(spans, t + 0.03);
      const chord = at >= 0 ? spans[at]!.chord : NO_CHORD;
      const change = chord !== prev;
      if (change && k > 0) segStart = k;
      prev = chord;
      let stroke = (pattern.slots[k - segStart] ?? '-') as Stroke;
      if (k === segStart && change) stroke = 'D';
      if (chord === NO_CHORD) stroke = '-';
      return { t, stroke, chord, label: k === 0 || change };
    });
    out.push({ start: a, end: b, slots });
  }
  return out;
}

/** "G ↓ ↓ ↑ ↓ ↑" per chord in a bar, with the chord name from `name`. */
export function barText(bar: StrumBar, name: (c: ChordId) => string): string {
  const parts: string[] = [];
  for (const s of bar.slots) {
    if (s.label) parts.push(s.chord === NO_CHORD ? '·' : name(s.chord));
    if (s.stroke !== '-') parts.push(s.stroke === 'D' ? '↓' : '↑');
  }
  return parts.join(' ');
}

/** Song pitch: up to an octave either way. */
export const PITCH_MAX = 12;
/** Past this, the shifted backing starts to sound processed (allowed, with a warning). */
export const PITCH_WARN = 7;
export const clampPitch = (p: number) => Math.max(-PITCH_MAX, Math.min(PITCH_MAX, Math.round(p)));

/** Practice speed limits: 50% to 100% in 5% steps. */
export const SPEED_MIN = 0.5;
export const SPEED_STEP = 0.05;

/** The live mix for Guitar mode: speed (tempo only) is kept apart from the key change. */
export function liveMix(m: { music: number; guide: number; key: number; speed: number }) {
  const speed = Math.max(SPEED_MIN, Math.min(1, Math.round(m.speed / SPEED_STEP) * SPEED_STEP));
  return { music: m.music, guide: m.guide, voice: 0, echo: 0, reverb: 0, key: clampPitch(m.key), speed };
}

/** One count-in beat at the song's tempo, slowed with the song. */
export const countInBeatMs = (bpm: number, speed: number) => 60000 / bpm / speed;

export interface SheetRow {
  /** The lyric line these bars go with (null: an intro, a gap or a song without lyrics). */
  line: KaraokeLine | null;
  bars: StrumBar[];
}

/**
 * The practice sheet's rows: each lyric line with the bars that start while it's sung (a little
 * before it counts), and bars of music without words in rows of four.
 */
export function sheetRows(lines: KaraokeLine[], bars: StrumBar[]): SheetRow[] {
  const rows: SheetRow[] = [];
  let free: StrumBar[] = [];
  const flush = () => {
    for (let i = 0; i < free.length; i += 4) rows.push({ line: null, bars: free.slice(i, i + 4) });
    free = [];
  };
  let li = -1;
  for (const b of bars) {
    while (li + 1 < lines.length && lines[li + 1]!.start - 0.3 <= b.start) {
      li++;
      flush();
      rows.push({ line: lines[li]!, bars: [] });
    }
    const line = li >= 0 ? lines[li]! : null;
    const row = rows[rows.length - 1];
    if (line && row?.line === line && b.start < line.end + 0.5) row.bars.push(b);
    else free.push(b);
  }
  flush();
  // Lines with no bars of their own (sung within a bar) keep their place with an empty row.
  return rows;
}
