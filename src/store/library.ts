import { create } from 'zustand';

/**
 * What a change touched. `library` is any edit to songs, albums, playlists… and also refreshes
 * the others; `plays` is a counted play (stats, play counts, recently played); `lyrics` is lyrics
 * added or removed. Screens re-query only for the domains they read (see `useQuery`).
 */
export type LibraryDomain = 'library' | 'plays' | 'lyrics';

/** Bumped after any library mutation; screens re-query when it changes. */
export const useLibraryVersion = create<Record<LibraryDomain, number> & { version: number }>(() => ({
  version: 0,
  library: 0,
  plays: 0,
  lyrics: 0,
}));

const bump = (domains: readonly LibraryDomain[]) =>
  useLibraryVersion.setState((s) => {
    const next: Partial<Record<LibraryDomain, number>> = {};
    for (const d of domains) next[d] = s[d] + 1;
    return { ...next, version: s.version + 1 };
  });

const ALL: readonly LibraryDomain[] = ['library', 'plays', 'lyrics'];

/** Something in the library changed: every query re-runs (immediately). */
export const bumpLibrary = () => {
  for (const d of ALL) cancelSoon(d);
  bump(ALL);
};

/** A play was counted: only play-dependent queries re-run. */
export const bumpPlays = () => bump(['plays']);

/** Lyrics were added or removed: only lyrics queries re-run. */
export const bumpLyrics = () => {
  cancelSoon('lyrics');
  bump(['lyrics']);
};

/** Trailing throttle for background jobs: at most one bump per domain every `SOON_MS`. */
export const SOON_MS = 2000;
const timers = new Map<LibraryDomain, ReturnType<typeof setTimeout>>();
function cancelSoon(d: LibraryDomain) {
  const t = timers.get(d);
  if (t) clearTimeout(t);
  timers.delete(d);
}
function soon(d: LibraryDomain, fire: () => void) {
  if (timers.has(d)) return;
  timers.set(
    d,
    setTimeout(() => {
      timers.delete(d);
      fire();
    }, SOON_MS),
  );
}

/** `bumpLibrary` for background loops (lookups, analysis…): coalesces bursts into one bump. */
export const bumpLibrarySoon = () => soon('library', bumpLibrary);

/** `bumpLyrics` for background lyrics jobs. */
export const bumpLyricsSoon = () => soon('lyrics', bumpLyrics);