import type { RemixKind } from '../db/repos/remix';
import type { Recipe } from './plan';

/** What kind of remix this is, in a few words ("Evolution", "Medley", "2010s megamix"). */
export function remixLabel(kind: RemixKind, recipe?: Recipe | null, smart = false): string {
  if (kind === 'evolution') return 'Evolution';
  if (kind === 'album') return 'Album remix';
  if (recipe?.mode === 'medley') return recipe.decade ? `${recipe.decade}s megamix` : 'Medley';
  if (recipe?.mode === 'edit')
    return recipe.edit === 'radio'
      ? 'Radio edit'
      : recipe.edit === 'loop'
        ? `${recipe.minutes ?? 10}-min loop`
        : 'Extended mix';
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
