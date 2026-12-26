import type { RemixKind } from '../db/repos/remix';
import type { Journey, Recipe } from './plan';

export const JOURNEYS: Record<Journey, { name: string; label: string }> = {
  workout: { name: 'Workout', label: 'Workout mix' },
  party: { name: 'Party', label: 'Party mix' },
  sleep: { name: 'Wind-down', label: 'Wind-down mix' },
};

/** What kind of remix this is, in a few words ("Evolution", "Medley", "2010s megamix"). */
export function remixLabel(kind: RemixKind, recipe?: Recipe | null, smart = false): string {
  if (kind === 'evolution') return 'Evolution';
  if (kind === 'album') return 'Album remix';
  if (recipe?.mode === 'weekly') return 'Your week';
  if (recipe?.mode === 'versus') return 'A vs B mashup';
  if (recipe?.mode === 'medley') return recipe.decade ? `${recipe.decade}s megamix` : 'Medley';
  if (recipe?.mode === 'edit')
    return recipe.edit === 'radio'
      ? 'Radio edit'
      : recipe.edit === 'loop'
        ? `${recipe.minutes ?? 10}-min loop`
        : 'Extended mix';
  if (recipe?.journey) return JOURNEYS[recipe.journey].label;
  return smart ? 'Smart remix' : 'Remix';
}

/** A recipe stored as JSON (listRemixTracks), or null. */
export function parseRecipe(json: string | null | undefined): Recipe | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as Recipe;
  } catch {
    return null;
  }
}
