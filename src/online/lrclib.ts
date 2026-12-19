import { normKey } from '../db/repos/library';
import { getJson } from './settings';

/** https://lrclib.net — free, open lyrics database with synced (LRC) lyrics; no account needed. */
const BASE = 'https://lrclib.net/api';

export interface LrclibRecord {
  id: number;
  trackName: string;
  artistName: string;
  albumName: string | null;
  duration: number;
  instrumental: boolean;
  plainLyrics: string | null;
  syncedLyrics: string | null;
}

export interface LyricsQuery {
  title: string;
  artist: string | null;
  album?: string | null;
  duration?: number;
}

export interface FoundLyrics {
  /** LRC text when synced lyrics exist, else plain text. */
  content: string;
  synced: boolean;
  instrumental: boolean;
}

const simple = (s: string) =>
  normKey(s)
    .replace(/\s*[([].*?[)\]]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Picks the closest record: matching title and artist, duration within 4 s, synced preferred. */
export function pickBest(records: LrclibRecord[], q: LyricsQuery): LrclibRecord | null {
  const title = simple(q.title);
  const artist = simple(q.artist ?? '');
  const scored = records
    .filter((r) => r.instrumental || r.syncedLyrics || r.plainLyrics)
    .map((r) => {
      const dt = q.duration && r.duration ? Math.abs(r.duration - q.duration) : 0;
      const titleOk = simple(r.trackName) === title || simple(r.trackName).includes(title) || title.includes(simple(r.trackName));
      const artistOk = !artist || simple(r.artistName).includes(artist) || artist.includes(simple(r.artistName));
      return { r, dt, ok: titleOk && artistOk && dt <= 4 };
    })
    .filter((x) => x.ok)
    .sort((a, b) => Number(!!b.r.syncedLyrics) - Number(!!a.r.syncedLyrics) || a.dt - b.dt);
  return scored[0]?.r ?? null;
}

function toFound(r: LrclibRecord): FoundLyrics {
  if (r.syncedLyrics) return { content: r.syncedLyrics, synced: true, instrumental: false };
  if (r.plainLyrics) return { content: r.plainLyrics, synced: false, instrumental: false };
  return { content: '', synced: false, instrumental: true };
}

const qs = (p: Record<string, string | number | null | undefined>) =>
  Object.entries(p)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join('&');

/** Exact signature lookup first, then a search. Returns null when nothing matches. */
export async function findLyrics(q: LyricsQuery, fetchImpl?: typeof fetch): Promise<FoundLyrics | null> {
  if (!q.title.trim()) return null;
  const duration = q.duration ? Math.round(q.duration) : undefined;
  if (q.artist) {
    const exact = await getJson<LrclibRecord>(
      `${BASE}/get?${qs({ track_name: q.title, artist_name: q.artist, album_name: q.album, duration })}`,
      12_000,
      fetchImpl,
    );
    if (exact && (exact.syncedLyrics || exact.plainLyrics || exact.instrumental)) {
      // Only trust the exact hit when it has synced lyrics or nothing better can exist.
      if (exact.syncedLyrics || exact.instrumental) return toFound(exact);
    }
    const results =
      (await getJson<LrclibRecord[]>(
        `${BASE}/search?${qs({ track_name: q.title, artist_name: q.artist })}`,
        12_000,
        fetchImpl,
      )) ?? [];
    const best = pickBest(exact ? [exact, ...results] : results, q);
    return best ? toFound(best) : null;
  }
  const results = (await getJson<LrclibRecord[]>(`${BASE}/search?${qs({ q: q.title })}`, 12_000, fetchImpl)) ?? [];
  const best = pickBest(results, q);
  return best ? toFound(best) : null;
}
