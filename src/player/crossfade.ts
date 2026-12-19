import type { TrackRow } from '../db/repos/library';

export const CROSSFADE_OPTIONS = [0, 2, 4, 6, 8, 12] as const;
export const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3] as const;

type Fadeable = Pick<TrackRow, 'albumId' | 'trackNo' | 'discNo' | 'longForm' | 'duration'>;

/**
 * Whether two consecutive queue items should crossfade. Consecutive tracks of the same album
 * stay gapless (live albums, DJ mixes), and spoken-word never fades.
 */
export function shouldCrossfade(cur: Fadeable, next: Fadeable, seconds: number): boolean {
  if (seconds <= 0) return false;
  if (cur.longForm || next.longForm) return false;
  if (cur.duration > 0 && cur.duration < seconds * 3) return false;
  const sameAlbum = cur.albumId !== null && cur.albumId === next.albumId;
  const sameDisc = (cur.discNo ?? 1) === (next.discNo ?? 1);
  if (sameAlbum && sameDisc && cur.trackNo !== null && next.trackNo === cur.trackNo + 1) return false;
  return true;
}

/** Equal-power gains for fade progress k ∈ [0, 1]: [outgoing, incoming]. */
export function fadeGains(k: number): [number, number] {
  const x = Math.min(1, Math.max(0, k));
  return [Math.cos((x * Math.PI) / 2), Math.sin((x * Math.PI) / 2)];
}

/** Next speed in the cycle (wraps). */
export function nextSpeed(rate: number): number {
  const i = SPEEDS.findIndex((s) => Math.abs(s - rate) < 0.01);
  return SPEEDS[(i + 1) % SPEEDS.length]!;
}

export const fmtRate = (r: number) => `${Number.isInteger(r) ? r.toFixed(1) : r}×`;
