import type { MoodScores } from '../ml/mood';
import { similarity } from './artwork';
import { getJson, musicBrainzTurn, sleep } from './settings';
import { cleanTitle } from './years';

/**
 * Song facts from free services (no keys, no accounts), so the phone doesn't have to work them
 * out by listening:
 * - ReccoBeats: finds the song by name (with its ISRC and popularity) and its audio features
 *   (energy, danceability, valence, acousticness, tempo, key…), which become its mood.
 * - MusicBrainz: curated genres of the album, else of the artist.
 * - iTunes Search: the song's primary genre, when MusicBrainz has none.
 * Only song, artist and album names are sent.
 */

const RECCO = 'https://api.reccobeats.com/v1';

export interface AudioFeatures {
  acousticness: number;
  danceability: number;
  energy: number;
  instrumentalness: number;
  liveness: number;
  loudness: number;
  speechiness: number;
  tempo: number;
  valence: number;
  key: number;
  mode: number;
}

export interface ReccoTrack {
  id: string;
  trackTitle: string;
  artists: { name: string }[];
  durationMs: number;
  isrc: string | null;
  popularity?: number;
}

/** Retries after ReccoBeats' 429 / 5xx (it sends Retry-After), then gives up with the error. */
let lastRecco = 0;
async function recco<T>(path: string, fetchImpl?: typeof fetch): Promise<T | null> {
  for (let attempt = 0; ; attempt++) {
    const wait = lastRecco + 250 - Date.now();
    lastRecco = Math.max(Date.now(), lastRecco + 250);
    if (wait > 0) await sleep(wait);
    try {
      return await getJson<T>(`${RECCO}${path}`, 12_000, fetchImpl);
    } catch (e) {
      if (attempt >= 2 || !/HTTP (429|50[0234])/.test((e as Error).message)) throw e;
      await sleep(2000 * (attempt + 1));
    }
  }
}

const mainArtist = (artist: string) => artist.split(/,|\s+feat\.?\s|\s+ft\.?\s|\s+&\s|\s+x\s/i)[0]!.trim();

/**
 * How well a found track matches ours (0..1): title and artist must agree, and the length must be
 * close when we know both. Below MATCH it's treated as not found.
 */
export const MATCH = 0.72;
export function matchScore(
  want: { title: string; artist: string; duration: number },
  got: ReccoTrack,
): number {
  const t = similarity(cleanTitle(want.title, want.artist), cleanTitle(got.trackTitle));
  const credits = got.artists.map((a) => a.name).join(', ');
  const a = Math.max(similarity(mainArtist(want.artist), credits), similarity(want.artist, credits));
  if (t < 0.6 || a === 0) return 0;
  let s = t * 0.6 + Math.min(1, a * 1.5) * 0.4;
  if (want.duration > 0 && got.durationMs > 0) {
    const off = Math.abs(want.duration - got.durationMs / 1000);
    if (off > 25) return 0;
    s -= Math.min(0.2, off / 60);
  }
  return s;
}

/** The ReccoBeats track for a song, or null when none matches well. */
export async function findReccoTrack(
  song: { title: string; artist: string; duration: number },
  fetchImpl?: typeof fetch,
): Promise<ReccoTrack | null> {
  // Its search matches titles only (adding the artist finds nothing); the artist is checked below.
  const q = cleanTitle(song.title, song.artist);
  const res = await recco<{ content: ReccoTrack[] }>(
    `/track/search?searchText=${encodeURIComponent(q)}&size=50`,
    fetchImpl,
  );
  let best: ReccoTrack | null = null;
  let bestScore = MATCH;
  for (const t of res?.content ?? []) {
    const s = matchScore(song, t) + (t.isrc ? 0.001 : 0);
    if (s > bestScore) {
      best = t;
      bestScore = s;
    }
  }
  return best;
}

export function audioFeatures(reccoId: string, fetchImpl?: typeof fetch) {
  return recco<AudioFeatures>(`/track/${reccoId}/audio-features`, fetchImpl);
}

const clamp01 = (x: number) => Math.round(Math.max(0, Math.min(1, x)) * 1000) / 1000;

/**
 * Audio features → the mood scores the on-device model gives (src/ml/mood.ts), so moods, mood
 * mixes and stats work the same whichever way a song was judged.
 */
export function featuresToMood(f: AudioFeatures): MoodScores {
  const loud = Math.max(0, Math.min(1, (f.loudness + 20) / 17));
  return {
    happy: clamp01(f.valence * 0.85 + f.energy * 0.15),
    sad: clamp01((1 - f.valence) * 0.65 + (1 - f.energy) * 0.35),
    relaxed: clamp01((1 - f.energy) * 0.6 + f.acousticness * 0.25 + (1 - loud) * 0.15),
    aggressive: clamp01(f.energy * 0.55 + loud * 0.25 + (1 - f.valence) * 0.2 - f.acousticness * 0.2),
    party: clamp01(f.danceability * 0.5 + f.energy * 0.3 + f.valence * 0.2),
    dance: clamp01(f.danceability),
    acoustic: clamp01(f.acousticness),
  };
}

// ---------- Genres ----------

interface MbGenre {
  name: string;
  count: number;
}

/** Title Case for genre names from MusicBrainz ("dance-pop" → "Dance-Pop", "r&b" → "R&B"). */
export function genreTitle(name: string): string {
  return name
    .split(' ')
    .map((w) =>
      w
        .split('-')
        .map((p) => (/^(r&b|edm|idm|uk|us)$/i.test(p) ? p.toUpperCase() : p.charAt(0).toUpperCase() + p.slice(1)))
        .join('-'),
    )
    .join(' ');
}

/** The strongest genres: the top one, plus others with at least half its votes (at most 3). */
export function pickGenres(list: MbGenre[]): string[] {
  const sorted = [...list].filter((g) => g.count > 0).sort((a, b) => b.count - a.count);
  const top = sorted[0]?.count ?? 0;
  return sorted
    .filter((g) => g.count >= Math.max(1, top / 2))
    .slice(0, 3)
    .map((g) => genreTitle(g.name));
}

const quote = (s: string) => `"${s.replace(/["\\]/g, ' ')}"`;

async function mbSearch<T>(url: string, fetchImpl?: typeof fetch): Promise<T | null> {
  for (let attempt = 0; ; attempt++) {
    await musicBrainzTurn();
    try {
      return await getJson<T>(url, 12_000, fetchImpl);
    } catch (e) {
      if (attempt >= 2 || !/HTTP 50[23]/.test((e as Error).message)) throw e;
      await sleep(1500 * (attempt + 1));
    }
  }
}

/**
 * Curated MusicBrainz genres and first release year of an album (best confident release group
 * match). Empty when MusicBrainz doesn't know it.
 */
export async function albumFacts(
  album: string,
  artist: string,
  fetchImpl?: typeof fetch,
): Promise<{ genres: string[]; year: number | null }> {
  const q = `releasegroup:${quote(album)} AND artist:${quote(mainArtist(artist))}`;
  const res = await mbSearch<{
    'release-groups': {
      id: string;
      title: string;
      score?: number;
      'first-release-date'?: string;
      'artist-credit'?: { name: string }[];
    }[];
  }>(`https://musicbrainz.org/ws/2/release-group/?query=${encodeURIComponent(q)}&fmt=json&limit=5`, fetchImpl);
  const hit = (res?.['release-groups'] ?? []).find(
    (g) =>
      (g.score ?? 0) >= 85 &&
      similarity(g.title, album) >= 0.6 &&
      similarity((g['artist-credit'] ?? []).map((c) => c.name).join(', '), artist) > 0,
  );
  if (!hit) return { genres: [], year: null };
  const y = Number(hit['first-release-date']?.slice(0, 4));
  const rg = await mbSearch<{ genres?: MbGenre[] }>(
    `https://musicbrainz.org/ws/2/release-group/${hit.id}?inc=genres&fmt=json`,
    fetchImpl,
  );
  return { genres: pickGenres(rg?.genres ?? []), year: Number.isFinite(y) && y > 1900 ? y : null };
}

/** Curated MusicBrainz genres of an artist. */
export async function artistGenres(artist: string, fetchImpl?: typeof fetch): Promise<string[]> {
  const name = mainArtist(artist);
  const res = await mbSearch<{ artists: { id: string; name: string; score?: number }[] }>(
    `https://musicbrainz.org/ws/2/artist/?query=${encodeURIComponent(`artist:${quote(name)}`)}&fmt=json&limit=3`,
    fetchImpl,
  );
  const hit = (res?.artists ?? []).find((a) => (a.score ?? 0) >= 90 && similarity(a.name, name) >= 0.8);
  if (!hit) return [];
  const a = await mbSearch<{ genres?: MbGenre[] }>(
    `https://musicbrainz.org/ws/2/artist/${hit.id}?inc=genres&fmt=json`,
    fetchImpl,
  );
  // An artist's genres are broader than one song's: keep the top two.
  return pickGenres(a?.genres ?? []).slice(0, 2);
}

let lastItunes = 0;

/** The song's primary genre on iTunes (Apple asks for about 20 searches a minute). */
export async function itunesGenre(title: string, artist: string, fetchImpl?: typeof fetch): Promise<string | null> {
  const wait = lastItunes + 3000 - Date.now();
  lastItunes = Math.max(Date.now(), lastItunes + 3000);
  if (wait > 0) await sleep(wait);
  const term = `${mainArtist(artist)} ${cleanTitle(title, artist)}`;
  const res = await getJson<{ results: { trackName: string; artistName: string; primaryGenreName?: string }[] }>(
    `https://itunes.apple.com/search?entity=song&limit=5&term=${encodeURIComponent(term)}`,
    12_000,
    fetchImpl,
  );
  const hit = (res?.results ?? []).find(
    (r) => similarity(r.trackName, cleanTitle(title, artist)) >= 0.7 && similarity(r.artistName, artist) > 0,
  );
  const g = hit?.primaryGenreName?.trim();
  // "Music" and "Soundtrack"-style catch-alls say nothing about the sound.
  return g && !/^(music|soundtrack|vocal)$/i.test(g) ? g : null;
}
