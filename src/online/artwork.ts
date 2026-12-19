import { normKey } from '../db/repos/library';
import { getJson, sleep } from './settings';

export interface ArtCandidate {
  /** Full-size image URL. */
  url: string;
  /** Small preview URL. */
  thumb: string;
  title: string;
  artist: string;
  source: 'iTunes' | 'Cover Art Archive';
  /** 0–1: how closely title/artist match the query. */
  score: number;
}

export interface AlbumQuery {
  title: string;
  artist: string | null;
}

const simple = (s: string) =>
  normKey(s)
    .replace(/\s*[([](deluxe|remaster|expanded|edition|bonus|anniversary)[^)\]]*[)\]]/gi, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Word-overlap similarity (Dice coefficient on words). */
export function similarity(a: string, b: string): number {
  const wa = simple(a).split(' ').filter(Boolean);
  const wb = simple(b).split(' ').filter(Boolean);
  if (!wa.length || !wb.length) return 0;
  const sb = new Set(wb);
  const common = wa.filter((w) => sb.has(w)).length;
  return (2 * common) / (wa.length + wb.length);
}

export function scoreCandidate(q: AlbumQuery, title: string, artist: string): number {
  const t = similarity(q.title, title);
  const a = q.artist ? similarity(q.artist, artist) : 0.5;
  return t * 0.6 + a * 0.4;
}

interface ItunesResult {
  collectionName: string;
  artistName: string;
  artworkUrl100?: string;
}

export async function searchItunes(q: AlbumQuery, fetchImpl?: typeof fetch): Promise<ArtCandidate[]> {
  const term = encodeURIComponent([q.artist, q.title].filter(Boolean).join(' '));
  const res = await getJson<{ results: ItunesResult[] }>(
    `https://itunes.apple.com/search?term=${term}&entity=album&limit=10`,
    12_000,
    fetchImpl,
  );
  return (res?.results ?? [])
    .filter((r) => r.artworkUrl100)
    .map((r) => ({
      url: r.artworkUrl100!.replace(/\/\d+x\d+bb\./, '/1000x1000bb.'),
      thumb: r.artworkUrl100!.replace(/\/\d+x\d+bb\./, '/300x300bb.'),
      title: r.collectionName,
      artist: r.artistName,
      source: 'iTunes' as const,
      score: scoreCandidate(q, r.collectionName, r.artistName),
    }));
}

interface MbRelease {
  id: string;
  title: string;
  'artist-credit'?: { name: string }[];
}

let lastMb = 0;

/** MusicBrainz asks for at most one request per second. */
export async function searchCoverArtArchive(q: AlbumQuery, fetchImpl?: typeof fetch): Promise<ArtCandidate[]> {
  const wait = lastMb + 1100 - Date.now();
  if (wait > 0) await sleep(wait);
  lastMb = Date.now();
  const query = [`release:"${q.title.replace(/"/g, '')}"`, q.artist ? `artist:"${q.artist.replace(/"/g, '')}"` : '']
    .filter(Boolean)
    .join(' AND ');
  const res = await getJson<{ releases: MbRelease[] }>(
    `https://musicbrainz.org/ws/2/release/?query=${encodeURIComponent(query)}&fmt=json&limit=5`,
    12_000,
    fetchImpl,
  );
  return (res?.releases ?? []).map((r) => {
    const artist = r['artist-credit']?.map((c) => c.name).join(', ') ?? '';
    return {
      url: `https://coverartarchive.org/release/${r.id}/front-1200`,
      thumb: `https://coverartarchive.org/release/${r.id}/front-250`,
      title: r.title,
      artist,
      source: 'Cover Art Archive' as const,
      score: scoreCandidate(q, r.title, artist),
    };
  });
}

/** Candidates from iTunes, falling back to Cover Art Archive; best match first. */
export async function findArtwork(q: AlbumQuery, fetchImpl?: typeof fetch): Promise<ArtCandidate[]> {
  let out: ArtCandidate[] = [];
  try {
    out = await searchItunes(q, fetchImpl);
  } catch {
    out = [];
  }
  if (!out.some((c) => c.score >= 0.8)) {
    try {
      out = [...out, ...(await searchCoverArtArchive(q, fetchImpl))];
    } catch {
      // keep what we have
    }
  }
  const seen = new Set<string>();
  return out
    .filter((c) => c.score >= 0.35 && !seen.has(c.url) && seen.add(c.url))
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);
}

/** A candidate good enough to apply without asking (bulk mode pre-selects these). */
export const confident = (c: ArtCandidate | undefined) => !!c && c.score >= 0.8;
