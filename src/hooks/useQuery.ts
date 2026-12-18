import { useCallback, useEffect, useRef, useState } from 'react';

import { openDb } from '../db/client';
import type { Db } from '../db/types';
import { useLibraryVersion } from '../store/library';

/**
 * Runs a DB query and re-runs it whenever the library changes or `deps` change.
 * Keeps the previous data while refetching (no flicker).
 */
export function useQuery<T>(
  fn: (db: Db) => Promise<T>,
  deps: unknown[] = [],
): {
  data: T | undefined;
  loading: boolean;
  error: Error | null;
  refresh: () => void;
} {
  const version = useLibraryVersion((s) => s.version);
  const [nonce, setNonce] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: T; error: Error | null } | null>(null);
  const fnRef = useRef(fn);
  const key = `${version}:${nonce}:${JSON.stringify(deps)}`;

  useEffect(() => {
    fnRef.current = fn;
  });

  useEffect(() => {
    let alive = true;
    openDb()
      .then((db) => fnRef.current(db))
      .then((data) => alive && setResult({ key, data, error: null }))
      .catch((error: Error) => alive && setResult((r) => ({ key, data: r?.data, error })));
    return () => {
      alive = false;
    };
  }, [key]);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);
  const data = result?.data;
  return { data, loading: data === undefined && result?.key !== key, error: result?.error ?? null, refresh };
}
