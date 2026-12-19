import { DISCOGS_LABELS } from './labels';

/** Friendlier names for Discogs' top-level genres ('' = never suggest). */
const PARENT_NAMES: Record<string, string> = {
  Blues: 'Blues',
  'Brass & Military': 'Brass & Military',
  "Children's": "Children's",
  Classical: 'Classical',
  Electronic: 'Electronic',
  'Folk, World, & Country': 'Folk & World',
  'Funk / Soul': 'Funk & Soul',
  'Hip Hop': 'Hip Hop',
  Jazz: 'Jazz',
  Latin: 'Latin',
  'Non-Music': '',
  Pop: 'Pop',
  Reggae: 'Reggae',
  Rock: 'Rock',
  'Stage & Screen': 'Soundtrack',
};

export function splitLabel(index: number): { parent: string; style: string } {
  const [parent = '', style = ''] = (DISCOGS_LABELS[index] ?? '').split('---');
  return { parent: PARENT_NAMES[parent] ?? parent, style };
}

/** Strongest styles as [labelIndex, score], best first. */
export function topStyles(acts: ArrayLike<number>, n = 10): [number, number][] {
  return Array.from({ length: acts.length }, (_, i): [number, number] => [i, acts[i] ?? 0])
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([i, s]) => [i, Math.round(s * 1000) / 1000]);
}

export interface GenreSuggestion {
  name: string;
  score: number;
}

/**
 * Turns style activations into a short list: the main genre (and a second one when it's close),
 * plus up to two specific styles. Thresholds keep weak guesses out.
 */
export function suggestGenres(acts: ArrayLike<number>): GenreSuggestion[] {
  const parents = new Map<string, number>();
  const styles: GenreSuggestion[] = [];
  for (let i = 0; i < acts.length; i++) {
    const p = acts[i] ?? 0;
    const { parent, style } = splitLabel(i);
    if (!parent) continue;
    parents.set(parent, Math.max(parents.get(parent) ?? 0, p));
    if (style) styles.push({ name: style, score: p });
  }
  const rankedParents = [...parents.entries()].sort((a, b) => b[1] - a[1]);
  const out: GenreSuggestion[] = [];
  const [first, second] = rankedParents;
  if (first && first[1] >= 0.1) out.push({ name: first[0], score: first[1] });
  if (first && second && second[1] >= 0.25 && second[1] >= first[1] * 0.6)
    out.push({ name: second[0], score: second[1] });
  styles.sort((a, b) => b.score - a.score);
  const best = styles[0]?.score ?? 0;
  let added = 0;
  for (const s of styles) {
    if (added >= 2 || s.score < 0.15 || s.score < best * 0.5) break;
    if (out.some((o) => o.name.toLowerCase() === s.name.toLowerCase())) continue;
    out.push(s);
    added++;
  }
  return out.map((s) => ({ name: s.name, score: Math.round(s.score * 1000) / 1000 }));
}
