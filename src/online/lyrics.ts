import { cleanTitle } from './years';
import { getJson, sleep } from './settings';

/**
 * Lyrics from LRCLIB (lrclib.net): free, no key, mostly synced (LRC). One request takes about
 * 0.2 s, versus minutes of on-device transcription. Callers check loadOnline() first.
 */
const API = 'https://lrclib.net/api';

export interface LrclibRecord {
  id: number;
  trackName: string;
  artistName: string;
  albumName?: string | null;
  duration?: number | null;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
}

export interface FoundLyrics {
  /** LRC when synced, plain text otherwise. */
  content: string;
  synced: boolean;
}

/** Spaces requests out a little; LRCLIB has no hard limit but asks apps to be gentle. */
let last = 0;
async function turn(): Promise<void> {
  const wait = last + 250 - Date.now();
  last = Math.max(Date.now(), last + 250);
  if (wait > 0) await sleep(wait);
}

/** The first credited artist ("A feat. B", "A, B", "A & B" → "A"). */
export const mainArtist = (artist: string) =>
  artist.split(/\s*(?:,|;|&|\bfeat\.?|\bft\.?|\bfeaturing\b|\s+x\s+|\/)\s*/i)[0]!.trim() || artist;

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * The best search result for a song: same title and artist (loosely), length within 4 s when
 * known, synced lyrics preferred. Null when nothing fits.
 */
export function pickLyrics(
  records: LrclibRecord[],
  song: { title: string; artist: string | null; duration: number | null },
): LrclibRecord | null {
  const title = norm(cleanTitle(song.title, song.artist));
  const artist = song.artist ? norm(mainArtist(song.artist)) : '';
  const fits = records.filter((r) => {
    if (!r.syncedLyrics && !r.plainLyrics && !r.instrumental) return false;
    const t = norm(cleanTitle(r.trackName));
    if (!t || !(t === title || t.includes(title) || title.includes(t))) return false;
    if (artist) {
      const a = norm(r.artistName);
      if (!(a.includes(artist) || artist.includes(a))) return false;
    }
    return !song.duration || !r.duration || Math.abs(r.duration - song.duration) <= 4;
  });
  const gap = (r: LrclibRecord) =>
    song.duration && r.duration ? Math.abs(r.duration - song.duration) : 2;
  fits.sort((a, b) => Number(!!b.syncedLyrics) - Number(!!a.syncedLyrics) || gap(a) - gap(b));
  return fits[0] ?? null;
}

const asFound = (r: LrclibRecord | null): FoundLyrics | 'instrumental' | null => {
  if (!r) return null;
  if (r.syncedLyrics?.trim()) return { content: r.syncedLyrics.trim(), synced: true };
  if (r.plainLyrics?.trim()) return { content: r.plainLyrics.trim(), synced: false };
  return r.instrumental ? 'instrumental' : null;
};

/**
 * Lyrics for a song, or 'instrumental' (LRCLIB knows it has no words), or null when not found.
 * Throws on network errors.
 */
export async function lookUpLyrics(
  song: { title: string; artist: string | null; album: string | null; duration: number | null },
  fetchImpl: typeof fetch = fetch,
): Promise<FoundLyrics | 'instrumental' | null> {
  const title = cleanTitle(song.title, song.artist);
  const artist = song.artist ? mainArtist(song.artist) : '';
  if (artist && song.duration) {
    // Exact match by title, artist and length (±2 s on LRCLIB's side).
    const q = new URLSearchParams({
      track_name: title,
      artist_name: artist,
      duration: String(Math.round(song.duration)),
    });
    await turn();
    const hit = asFound(await getJson<LrclibRecord>(`${API}/get?${q}`, 12_000, fetchImpl));
    if (hit) return hit;
  }
  const searches = artist
    ? [new URLSearchParams({ track_name: title, artist_name: artist }), new URLSearchParams({ q: `${title} ${artist}` })]
    : [new URLSearchParams({ track_name: title })];
  for (const q of searches) {
    await turn();
    const found = asFound(pickLyrics((await getJson<LrclibRecord[]>(`${API}/search?${q}`, 12_000, fetchImpl)) ?? [], song));
    if (found) return found;
  }
  return null;
}
