import { similarity } from './artwork';
import { getJson, musicBrainzTurn, sleep } from './settings';

/**
 * Release years from MusicBrainz, for libraries whose tags have none (evolution remixes order an
 * artist's songs by year). Albums are looked up as release groups (one request dates the whole
 * album); songs without an album as recordings, taking the earliest release.
 */

/** Video-upload decorations that aren't part of the song's name. */
export function cleanTitle(title: string, artist?: string | null): string {
  let t = title;
  if (artist) {
    const lead = `${artist} - `;
    if (t.toLowerCase().startsWith(lead.toLowerCase())) t = t.slice(lead.length);
  }
  t = t.replace(
    /\s*[([][^)\]]*\b(official|audio|video|lyrics?|visuali[sz]er|live|music video|hd|hq)\b[^)\]]*[)\]]/gi,
    '',
  );
  t = t.replace(/\s+(ft\.?|feat\.?|featuring)\s.*$/i, '');
  return t.trim() || title;
}

const mainArtist = (artist: string) => artist.split(/,|\s+feat\.?\s|\s+&\s|\s+x\s/i)[0]!.trim();

const quote = (s: string) => `"${s.replace(/["\\]/g, ' ')}"`;

const yearOf = (date: string | undefined) => {
  const y = Number(date?.slice(0, 4));
  return Number.isFinite(y) && y > 1900 ? y : null;
};

interface MbReleaseGroup {
  title: string;
  score?: number;
  'first-release-date'?: string;
  'artist-credit'?: { name: string }[];
}

interface MbRecording {
  title: string;
  score?: number;
  'first-release-date'?: string;
  'artist-credit'?: { name: string }[];
}

const credit = (c: { name: string }[] | undefined) => c?.map((x) => x.name).join(', ') ?? '';

/**
 * A MusicBrainz search, waiting our turn. Its search servers answer 503 when busy; those are
 * retried a couple of times with a pause, and still-busy errors are thrown (not "no match").
 */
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

/** The first release year of an album, or null when MusicBrainz has no confident match. */
export async function albumYear(
  album: string,
  artist: string,
  fetchImpl?: typeof fetch,
): Promise<number | null> {
  const q = `releasegroup:${quote(album)} AND artist:${quote(mainArtist(artist))}`;
  const res = await mbSearch<{ 'release-groups': MbReleaseGroup[] }>(
    `https://musicbrainz.org/ws/2/release-group/?query=${encodeURIComponent(q)}&fmt=json&limit=10`,
    fetchImpl,
  );
  const years = (res?.['release-groups'] ?? [])
    .filter(
      (g) =>
        (g.score ?? 0) >= 85 &&
        similarity(g.title, album) >= 0.6 &&
        similarity(credit(g['artist-credit']), artist) > 0,
    )
    .map((g) => yearOf(g['first-release-date']))
    .filter((y): y is number => y !== null);
  return years.length ? Math.min(...years) : null;
}

/** The first release year of a song (its earliest release), or null. */
export async function songYear(
  title: string,
  artist: string,
  fetchImpl?: typeof fetch,
): Promise<number | null> {
  const t = cleanTitle(title, artist);
  const q = `recording:${quote(t)} AND artist:${quote(mainArtist(artist))}`;
  const res = await mbSearch<{ recordings: MbRecording[] }>(
    `https://musicbrainz.org/ws/2/recording/?query=${encodeURIComponent(q)}&fmt=json&limit=25`,
    fetchImpl,
  );
  const years = (res?.recordings ?? [])
    .filter(
      (r) =>
        (r.score ?? 0) >= 80 &&
        similarity(r.title, t) >= 0.8 &&
        similarity(credit(r['artist-credit']), artist) > 0,
    )
    .map((r) => yearOf(r['first-release-date']))
    .filter((y): y is number => y !== null);
  return years.length ? Math.min(...years) : null;
}
