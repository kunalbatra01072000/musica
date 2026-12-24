// expo-router's focus context: its `useIsFocused` throws outside a screen (e.g. the player overlay).
import { IsFocusedContext } from 'expo-router/build/react-navigation/core/useIsFocused';
import { use, useCallback, useEffect, useRef, useState } from 'react';

import { openDb } from '../db/client';
import type { Db } from '../db/types';
import { type LibraryDomain, useLibraryVersion } from '../store/library';

const DEFAULT_ON: readonly LibraryDomain[] = ['library'];
/** For queries that read play counts, play history or stats. */
export const WITH_PLAYS: readonly LibraryDomain[] = ['library', 'plays'];
/** For queries that read lyrics. */
export const WITH_LYRICS: readonly LibraryDomain[] = ['library', 'lyrics'];
const PAUSED = 'paused';

/** True while the screen this component lives in is focused (always true outside a screen). */
export function useScreenFocused(): boolean {
  return use(IsFocusedContext) ?? true;
}

/** The versions of `domains`, as one comparable string. */
export const versionStamp = (
  s: Record<LibraryDomain, number>,
  domains: readonly LibraryDomain[],
): string => domains.map((d) => s[d]).join('.');

/**
 * Runs a DB query and re-runs it when `deps` change or the library changes in one of the
 * `on` domains (default: library edits only; add `plays` for play counts/stats, `lyrics` for
 * lyrics). While the screen is hidden (another tab or a pushed screen) library changes are
 * held back and the query re-runs once when the screen is focused again.
 * Keeps the previous data while refetching (no flicker).
 */
export function useQuery<T>(
  fn: (db: Db) => Promise<T>,
  deps: unknown[] = [],
  { on = DEFAULT_ON }: { on?: readonly LibraryDomain[] } = {},
): {
  data: T | undefined;
  loading: boolean;
  error: Error | null;
  refresh: () => void;
} {
  const focused = useScreenFocused();
  const domains = on.join(',');
  const stamp = useLibraryVersion((s) =>
    focused ? versionStamp(s, domains.split(',') as LibraryDomain[]) : PAUSED,
  );
  const [nonce, setNonce] = useState(0);
  const [result, setResult] = useState<{ req: string; data?: T; error: Error | null } | null>(null);
  const fnRef = useRef(fn);
  const last = useRef<{ req: string; stamp: string } | null>(null);
  const seq = useRef(0);
  const req = `${nonce}:${domains}:${JSON.stringify(deps)}`;

  useEffect(() => {
    fnRef.current = fn;
  });

  useEffect(() => {
    const live = versionStamp(useLibraryVersion.getState(), domains.split(',') as LibraryDomain[]);
    const prev = last.current;
    if (prev?.req === req) {
      // Hidden: wait for focus. Focused again with nothing new: keep what we have.
      if (stamp === PAUSED || prev.stamp === live) return;
    }
    last.current = { req, stamp: live };
    const id = ++seq.current;
    openDb()
      .then((db) => fnRef.current(db))
      .then((data) => id === seq.current && setResult({ req, data, error: null }))
      .catch(
        (error: Error) => id === seq.current && setResult((r) => ({ req, data: r?.data, error })),
      );
  }, [stamp, req, domains]);

  useEffect(
    () => () => {
      // Drop results that arrive after unmount; a remount (StrictMode, Fast Refresh) refetches.
      seq.current++;
      last.current = null;
    },
    [],
  );

  const refresh = useCallback(() => setNonce((n) => n + 1), []);
  const data = result?.data;
  return {
    data,
    loading: data === undefined && result?.req !== req,
    error: result?.error ?? null,
    refresh,
  };
}
