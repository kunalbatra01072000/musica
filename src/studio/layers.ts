import type { Recording, StudioMixSettings } from '../db/repos/studio';

/**
 * Vocal layering rules (src/studio/recordings.ts does the mixing). A layer is sung over a
 * "backing": an earlier recording mixed over the whole song.
 */

/** How a recording is mixed into a backing: plain takes keep their key and, then, the guide. */
export function backingMix(base: Recording): { mix: StudioMixSettings; guideBaked: boolean } {
  // A layered recording's backing is already in its key (and has the guide when it was baked in).
  // A plain take in another key gets the guide mixed in at its level: the live engine would
  // otherwise shift the backing's key a second time to play the guide alongside.
  const shifted = !base.backingPath && base.mix.key !== 0;
  return {
    mix: { ...base.mix, key: base.backingPath ? 0 : base.mix.key, guide: shifted ? base.mix.guide : 0 },
    guideBaked: base.guideBaked || shifted,
  };
}

/** The mix settings a layer is rendered (and sung) with: no key change, no guide when it's baked in. */
export const layerMix = (mix: StudioMixSettings, guideBaked: boolean): StudioMixSettings => ({
  ...mix,
  key: 0,
  guide: guideBaked ? 0 : mix.guide,
});

/** Song stretch a layer's mix covers: both takes, so the earlier singing isn't cut off. */
export function layerSpan(base: Recording, songStart: number, takeSeconds: number): [number, number] {
  const baseEnd = base.mixEnd ?? base.mixStart + base.duration;
  return [Math.min(base.mixStart, songStart), Math.max(baseEnd, songStart + takeSeconds + 1.5)];
}

/** The song stretch a recording covers (s); another voice sung over it is recorded within it. */
export const takeSpan = (r: Recording): { start: number; end: number } => ({
  start: r.mixStart,
  end: r.mixEnd ?? r.mixStart + r.duration,
});
