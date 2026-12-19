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

/** Regional styles the model confuses easily (K-pop for any polished pop): only when strong. */
const REGIONAL = new Set([
  'K-pop',
  'J-pop',
  'Kayōkyoku',
  'City Pop',
  'Bollywood',
  'Chanson',
  'Schlager',
  'Europop',
  'Cantopop',
  'Mandopop',
  'Laïkó',
  'Enka',
]);

/**
 * Main genres from a track's strongest styles ([labelIndex, score], best first), strongest first.
 * Each genre adds up its styles' scores, so evidence spread over several Pop styles (Ballad,
 * Vocal…) isn't beaten by one Rock style. Crossover styles (Synth-pop, Pop Rock…) count half
 * towards Pop. Only the top styles are used, so big families (Electronic has 106) don't win by size.
 */
export function mainGenres(styles: [number, number][]): GenreSuggestion[] {
  const totals = new Map<string, number>();
  const add = (g: string, v: number) => totals.set(g, (totals.get(g) ?? 0) + v);
  for (const [i, score] of styles.slice(0, 10)) {
    const { parent, style } = splitLabel(i);
    if (!parent) continue;
    if (parent !== 'Pop' && /\bpop\b/i.test(style)) {
      add(parent, score / 2);
      add('Pop', score / 2);
    } else add(parent, score);
  }
  const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1]);
  const out: GenreSuggestion[] = [];
  const [first, second] = ranked;
  if (first && first[1] >= 0.15) out.push({ name: first[0], score: first[1] });
  if (first && second && second[1] >= 0.2 && second[1] >= first[1] * 0.7)
    out.push({ name: second[0], score: second[1] });
  return out.map((s) => ({ name: s.name, score: Math.round(s.score * 1000) / 1000 }));
}

/**
 * Turns style activations into a short list: the main genre (and a second one when it's close),
 * then up to two confident specific styles. Main genres always come first.
 */
export function suggestGenres(acts: ArrayLike<number>): GenreSuggestion[] {
  return suggestFromStyles(topStyles(acts, 10));
}

/** Same as suggestGenres, from stored top styles. */
export function suggestFromStyles(styles: [number, number][]): GenreSuggestion[] {
  const out = mainGenres(styles);
  const best = styles[0]?.[1] ?? 0;
  let added = 0;
  for (const [i, score] of styles) {
    if (added >= 2 || score < 0.2 || score < best * 0.5) break;
    const { parent, style } = splitLabel(i);
    if (!parent || !style || (REGIONAL.has(style) && score < 0.45)) continue;
    if (out.some((o) => o.name.toLowerCase() === style.toLowerCase())) continue;
    out.push({ name: style, score: Math.round(score * 1000) / 1000 });
    added++;
  }
  return out;
}

/** Averages several tracks' top styles (e.g. an album) into one top-styles list. */
export function meanStyles(lists: [number, number][][], n = 10): [number, number][] {
  const sum = new Map<number, number>();
  for (const l of lists) for (const [i, s] of l) sum.set(i, (sum.get(i) ?? 0) + s / lists.length);
  return [...sum.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
}
