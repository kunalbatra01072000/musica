import { create } from 'zustand';

import { openDb } from '../db/client';
import { getSetting, setSetting } from '../db/repos/settings';

/** Internet lookups are off by default; nothing touches the network unless this is on. */
export const useOnline = create<{ enabled: boolean; loaded: boolean }>(() => ({
  enabled: false,
  loaded: false,
}));

export async function loadOnline(): Promise<boolean> {
  const s = useOnline.getState();
  if (s.loaded) return s.enabled;
  const enabled = await getSetting(await openDb(), 'online.enabled', false);
  useOnline.setState({ enabled, loaded: true });
  return enabled;
}

export async function setOnline(enabled: boolean): Promise<void> {
  useOnline.setState({ enabled, loaded: true });
  await setSetting(await openDb(), 'online.enabled', enabled);
}

export const USER_AGENT =
  'musica/2.0 (personal offline music player; https://github.com/kunalbatra01072000/musica)';

/** fetch with a timeout and the app's User-Agent; throws on HTTP errors except 404 (→ null). */
export async function getJson<T>(
  url: string,
  timeoutMs = 12_000,
  fetchImpl: typeof fetch = fetch,
): Promise<T | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: ctrl.signal,
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let lastMb = 0;

/** MusicBrainz asks for at most one request per second (shared by every lookup). */
export async function musicBrainzTurn(): Promise<void> {
  const wait = lastMb + 1100 - Date.now();
  lastMb = Math.max(Date.now(), lastMb + 1100);
  if (wait > 0) await sleep(wait);
}
