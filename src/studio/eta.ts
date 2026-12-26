/**
 * Time left (s) for a job that's `progress` (0..1) done after `elapsedMs`, assuming it keeps its
 * pace. Null until there's enough to go on (the first 10% and a few seconds) or once it's done.
 */
export function etaSeconds(elapsedMs: number, progress: number): number | null {
  if (!(progress >= 0.1) || progress >= 1 || elapsedMs < 5000) return null;
  return Math.round(((elapsedMs / 1000) * (1 - progress)) / progress);
}

/** "about 4 min left", "about 1 min left", "less than a minute left". */
export function fmtEta(seconds: number | null): string | null {
  if (seconds === null) return null;
  if (seconds < 50) return 'less than a minute left';
  const min = Math.round(seconds / 60);
  if (min < 60) return `about ${Math.max(1, min)} min left`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `about ${h} h${m ? ` ${m} min` : ''} left`;
}

/** "12 MB of 166 MB" while downloading. */
export function fmtDownloaded(fraction: number, totalMb: number): string {
  const done = Math.min(totalMb, Math.max(0, Math.round(fraction * totalMb)));
  return `${done} MB of ${totalMb} MB`;
}
