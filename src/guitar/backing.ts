import { Directory, File, Paths } from 'expo-file-system';

import type { GuitarChart } from '../db/repos/guitar';
import { chordUsage } from './chords';
import { type Simplify, simplifyChords, strumBars } from './practice';
import { capoChoices } from './shapes';
import { PATTERNS, type StrumPattern } from './strum';
import { StrumRenderer, strumPlucks, wavBytes } from './strumSynth';

export type Backing = 'strum-guide' | 'strum' | 'instrumental' | 'original';

export const BACKINGS: { id: Backing; label: string; hint: string }[] = [
  { id: 'strum-guide', label: 'Strum + guide vocal', hint: 'A guitar strumming your chords, and the singer softly' },
  { id: 'strum', label: 'Guitar strum', hint: 'Just a guitar strumming your chords' },
  { id: 'instrumental', label: 'Instrumental + guide', hint: 'The song without the singer, and the singer softly' },
  { id: 'original', label: 'Original', hint: 'The song as it is' },
];

export const isStrum = (b: Backing) => b === 'strum' || b === 'strum-guide';

/** The pattern a chart is played and shown with: the suggestion, or down-strums on the beat when unsure. */
export function chartPattern(chart: GuitarChart): StrumPattern {
  const suggested = PATTERNS.find((p) => p.id === chart.strum.pattern);
  return chart.strum.confidence !== 'low' && suggested ? suggested : PATTERNS[0]!;
}

const dir = () => new Directory(Paths.cache, 'guitar-strum');

/**
 * The strum backing for a song as a WAV (made once per song, chord level and pattern; kept until
 * another is made). Played in the song's own key: the engine's key change shifts it with the rest.
 */
export async function strumBacking(
  trackId: number,
  chart: GuitarChart,
  level: Simplify,
  onProgress?: (p: number) => void,
): Promise<string> {
  const pattern = chartPattern(chart);
  const d = dir();
  if (!d.exists) d.create();
  const f = new File(d, `${trackId}-${level}-${pattern.id}-v1.wav`);
  if (f.exists && (f.size ?? 0) > 44) return f.uri;
  for (const old of d.list()) old.delete();
  const spans = simplifyChords(chart.chords, chart.bars, chart.beats, level);
  // The shapes a guitarist would use in the song's key: the easiest capo.
  const capo = capoChoices(chordUsage(spans))[0]?.capo ?? 0;
  const r = new StrumRenderer(strumPlucks(strumBars(spans, chart.bars, chart.beats, pattern), capo), chart.duration);
  while (!r.finished) {
    onProgress?.(r.step() * 0.9);
    // Let the screen draw between chunks.
    await new Promise((res) => setTimeout(res, 0));
  }
  const tmp = new File(d, `${trackId}.part`);
  await tmp.write(wavBytes(r.samples()));
  tmp.move(f);
  onProgress?.(1);
  return f.uri;
}
