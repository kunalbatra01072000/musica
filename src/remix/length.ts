import type { Rhythm } from './analyze';
import { planRemix, type PlanOptions, type Recipe, type RemixPlan, type RemixSong } from './plan';

/** Remix lengths offered in Settings for album and evolution remixes. */
export type RemixLength = 'short' | 'medium' | 'long';

export const REMIX_LENGTHS: Record<RemixLength, { label: string; scale: number }> = {
  short: { label: 'Short', scale: 0.45 },
  medium: { label: 'Medium', scale: 1 },
  long: { label: 'Long', scale: 1.7 },
};

/** Length multipliers tried for the remix maker's slider, shortest first. */
const SCALES = [0.25, 0.35, 0.5, 0.65, 0.8, 1, 1.25, 1.6, 2, 2.6];

/**
 * A stand-in for a song that hasn't been analysed: a steady 4/4 groove at `bpm` with a
 * chorus a third of the way in, as long as the real song.
 */
function standIn(id: number, duration: number, bpm: number): RemixSong {
  const bar = 240 / bpm;
  const nBars = Math.max(8, Math.floor((duration - 2) / bar));
  const bars = Array.from({ length: nBars }, (_, i) => 1 + i * bar);
  const beats = bars.flatMap((b) => [0, 1, 2, 3].map((k) => b + (k * bar) / 4));
  const chorus = Math.min(nBars - 8, Math.max(0, Math.round(nBars / 3 / 8) * 8));
  const segments: Rhythm['segments'] = [];
  for (let b = 0; b + 4 <= nBars; b += 8) {
    const hook = b === chorus;
    segments.push({
      start: b,
      end: Math.min(nBars, b + 8),
      label: hook ? 'chorus' : 'verse',
      energy: hook ? 0.9 : 0.5,
      repeat: hook ? 1 : 0.3,
      hook: hook ? 0.9 : 0.4,
    });
  }
  return {
    id,
    title: '',
    artist: null,
    path: '',
    rhythm: {
      version: 1,
      duration,
      bpm,
      steady: true,
      beats,
      bars,
      key: 0,
      minor: false,
      keyConfidence: 0.5,
      loudness: -10,
      energy: bars.map((_, b) => (b >= chorus && b < chorus + 8 ? 0.9 : 0.5)),
      segments,
    },
    plays: 0,
    favorite: false,
  };
}

/** Roughly how long a remix of songs this long comes out (s) at length `scale`. */
export function estimateLength(
  durations: number[],
  scale: number,
  kind: PlanOptions['kind'] = 'mix',
  recipe?: Recipe,
): number {
  if (durations.length < 2) return 0;
  const key = `${kind}|${scale}|${JSON.stringify(recipe ?? {})}|${durations.map(Math.round).join(',')}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const songs = durations.map((d, i) => standIn(i + 1, Math.max(45, d), 116 + ((i * 5) % 12)));
  const seconds = planRemix(songs, { seed: 1, keepOrder: true, kind, scale, recipe }).duration;
  if (cache.size > 300) cache.clear();
  cache.set(key, seconds);
  return seconds;
}

const cache = new Map<string, number>();

/** The recipe parts that change how long the maker says a remix is (only Style: medley). */
export const lengthRecipe = (r?: Recipe): Recipe | undefined =>
  r?.mode === 'medley' ? { mode: 'medley' } : undefined;

/** A remix lands within this share of the length the maker showed. */
export const LENGTH_TOLERANCE = 0.1;

/**
 * Plans the real songs so the remix comes out as long as `target` seconds (what the maker's
 * slider said for these songs). The estimate uses stand-ins at one steady tempo; real songs (and
 * DJ tricks, journeys, hooks late in a song) can make the same `scale` run far longer, so the
 * scale is searched (log bisection: length grows with scale) until it fits.
 */
export function planToLength(songs: RemixSong[], opts: PlanOptions, target: number): RemixPlan {
  const first = planRemix(songs, opts);
  if (!(target > 0) || songs.length < 2) return first;
  const miss = (p: RemixPlan) => Math.abs(p.duration - target) / target;
  let best = first;
  if (miss(best) <= LENGTH_TOLERANCE) return best;
  let lo = 0.05;
  let hi = 5;
  if (first.duration > target) hi = opts.scale ?? 1;
  else lo = opts.scale ?? 1;
  for (let i = 0; i < 14; i++) {
    const scale = Math.sqrt(lo * hi);
    const p = planRemix(songs, { ...opts, scale });
    if (miss(p) < miss(best)) best = p;
    if (miss(best) <= LENGTH_TOLERANCE / 2) break;
    if (p.duration > target) hi = scale;
    else lo = scale;
  }
  return best;
}

/** "Under 1 min", "About 3 min" (estimates are rough, so "under" keeps a margin). */
export function lengthLabel(seconds: number): string {
  return seconds < 45 ? 'Under 1 min' : `About ${Math.max(1, Math.round(seconds / 60))} min`;
}

export interface LengthStop {
  scale: number;
  seconds: number;
  label: string;
}

/**
 * The lengths the slider offers for these songs: one stop per minute between the shortest and
 * the longest remix they make (each label shown once), shortest first.
 */
export function lengthStops(
  durations: number[],
  kind: PlanOptions['kind'] = 'mix',
  recipe?: Recipe,
): LengthStop[] {
  if (durations.length < 2) return [];
  return toStops(SCALES.map((scale) => [scale, estimateLength(durations, scale, kind, recipe)]));
}

/**
 * lengthStops without holding up the UI: one plan at a time, yielding in between. Null when
 * `cancelled()` turns true meanwhile.
 */
export async function lengthStopsAsync(
  durations: number[],
  cancelled: () => boolean,
  kind: PlanOptions['kind'] = 'mix',
): Promise<LengthStop[] | null> {
  if (durations.length < 2) return [];
  const estimates: [number, number][] = [];
  for (const scale of SCALES) {
    await new Promise((r) => setTimeout(r, 0));
    if (cancelled()) return null;
    estimates.push([scale, estimateLength(durations, scale, kind)]);
  }
  return toStops(estimates);
}

function toStops(estimates: [number, number][]): LengthStop[] {
  const stops: LengthStop[] = [];
  for (const [scale, seconds] of estimates) {
    const label = lengthLabel(seconds);
    const last = stops[stops.length - 1];
    if (last && (last.label === label || seconds <= last.seconds)) {
      // Same length on the slider: keep the multiplier nearest the default.
      if (last.label === label && Math.abs(scale - 1) < Math.abs(last.scale - 1))
        stops[stops.length - 1] = { scale, seconds, label };
      continue;
    }
    stops.push({ scale, seconds, label });
  }
  return stops;
}

/** The stop nearest the default length. */
export const defaultStop = (stops: LengthStop[]) =>
  stops.reduce(
    (best, s, i) => (Math.abs(s.scale - 1) < Math.abs(stops[best]!.scale - 1) ? i : best),
    0,
  );
