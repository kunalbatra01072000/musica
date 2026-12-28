import type { KaraokeLine } from '../studio/melody';
import {
  type ChordId,
  type ChordSpan,
  NO_CHORD,
  shapeName,
  spanAt,
  transpose,
} from './chords';
import { shapeWithCapo } from './shapes';

/** A lyric word with the chord that starts on it (if one does). */
export interface ChordWord {
  text: string;
  chord: ChordId | null;
  start: number;
}

/**
 * Places chord changes on a line's words: a change goes on the first word sung from it (a little
 * early counts, singers anticipate), and the chord playing when the line starts goes on its first
 * word.
 */
export function chordsOverLine(line: KaraokeLine, spans: ChordSpan[]): ChordWord[] {
  const words: ChordWord[] = line.words.map((w) => ({ text: w.text, chord: null, start: w.start }));
  if (!words.length) return words;
  const first = spanAt(spans, line.start + 0.05);
  if (first >= 0 && spans[first]!.chord !== NO_CHORD) words[0]!.chord = spans[first]!.chord;
  for (const s of spans) {
    if (s.start <= line.start + 0.05 || s.start >= line.end) continue;
    let i = words.findIndex((w) => w.start >= s.start - 0.15);
    if (i < 0) i = words.length - 1;
    words[i]!.chord = s.chord === NO_CHORD ? null : s.chord;
  }
  return words;
}

/** Chord per beat for each bar: [bar][beat] (null when the chord carries on from before). */
export function barGrid(spans: ChordSpan[], bars: number[], beats: number[]): (ChordId | null)[][] {
  const grid: (ChordId | null)[][] = [];
  let prev: ChordId | undefined;
  for (let b = 0; b < bars.length; b++) {
    const start = bars[b]!;
    const end = bars[b + 1] ?? start + (bars.length > 1 ? bars[1]! - bars[0]! : 2);
    const inBar = beats.filter((t) => t >= start - 0.02 && t < end - 0.02);
    const row = (inBar.length ? inBar : [start]).map((t) => {
      const i = spanAt(spans, t + 0.02);
      const c = i >= 0 ? spans[i]!.chord : NO_CHORD;
      const shown = c === prev ? null : c;
      prev = c;
      return shown;
    });
    grid.push(row);
  }
  return grid;
}

export interface SheetOptions {
  title: string;
  artist: string | null;
  /** Song pitch change (semitones) and capo: chords are written as the shapes to play. */
  semitones: number;
  capo: number;
  flats: boolean;
  strum: string | null;
}

const played = (c: ChordId, o: SheetOptions) =>
  c < 0 ? 'N.C.' : shapeName(shapeWithCapo(transpose(c, o.semitones), o.capo).chord);

/**
 * A ChordPro chord sheet ([G]words), with the capo and strumming pattern as comments. Lyrics
 * lines carry their chords; stretches without words are written as bars (| G | D |).
 */
export function chordPro(
  spans: ChordSpan[],
  lines: KaraokeLine[],
  bars: number[],
  beats: number[],
  o: SheetOptions,
): string {
  const out: string[] = [`{title: ${o.title}}`];
  if (o.artist) out.push(`{artist: ${o.artist}}`);
  if (o.capo) out.push(`{capo: ${o.capo}}`);
  if (o.semitones)
    out.push(`{comment: Song pitch ${o.semitones > 0 ? '+' : ''}${o.semitones} semitones}`);
  if (o.strum) out.push(`{comment: Strum ${o.strum}}`);
  out.push('');
  const grid = barGrid(spans, bars, beats);
  const barLine = (from: number, to: number) => {
    const cells: string[] = [];
    for (let b = 0; b < bars.length; b++) {
      if (bars[b]! < from - 0.05 || bars[b]! >= to - 0.05) continue;
      const names = grid[b]!.filter((c): c is ChordId => c !== null).map((c) => played(c, o));
      cells.push(names.length ? names.join(' ') : '/');
    }
    const rows: string[] = [];
    for (let i = 0; i < cells.length; i += 4) rows.push(`| ${cells.slice(i, i + 4).join(' | ')} |`);
    return rows;
  };
  let t = 0;
  for (const line of lines) {
    if (line.start - t >= 2) out.push(...barLine(t, line.start));
    out.push(
      chordsOverLine(line, spans)
        .map((w) => (w.chord !== null ? `[${played(w.chord, o)}]` : '') + w.text)
        .join(' '),
    );
    t = line.end;
  }
  const end = spans.length ? spans[spans.length - 1]!.end : t;
  if (end - t >= 2) out.push(...barLine(t, end));
  out.push('', '{comment: Chords worked out by musica on the phone; they may need a touch-up.}');
  return out.join('\n');
}
