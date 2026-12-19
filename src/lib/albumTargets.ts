/** Orders albums by how likely they are the right home for the songs being moved. */

export interface MovingTrack {
  albumId: number | null;
  title: string;
  artist: string | null;
  album: string | null;
  albumArtist: string | null;
  originalName: string;
}

export interface CandidateAlbum {
  id: number;
  title: string;
  albumArtist: string | null;
}

const norm = (s: string | null | undefined) =>
  (s ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

const IGNORED = new Set([
  'the',
  'and',
  'feat',
  'ft',
  'with',
  'from',
  'unknown',
  'album',
  'track',
  'remastered',
]);

const words = (s: string) => new Set(s.split(' ').filter((w) => w.length >= 3 && !IGNORED.has(w)));

function score(album: CandidateAlbum, tracks: MovingTrack[]): number {
  let best = 0;
  const title = norm(album.title);
  const titleWords = words(title);
  const artist = norm(album.albumArtist);
  for (const t of tracks) {
    let s = 0;
    if (artist && (artist === norm(t.artist) || artist === norm(t.albumArtist))) s += 4;
    const hay = `${norm(t.album)} ${norm(t.originalName.replace(/\.[^.]+$/, ''))} ${norm(t.title)}`;
    if (title.length >= 3 && ` ${hay} `.includes(` ${title} `)) s += 3;
    const hayWords = words(hay);
    let shared = 0;
    for (const w of titleWords) if (hayWords.has(w)) shared++;
    s += Math.min(shared, 3);
    best = Math.max(best, s);
  }
  return best;
}

/** Best matches first (same artist, matching names), then by title; skips the albums they're all already in. */
export function rankAlbums<A extends CandidateAlbum>(albums: A[], tracks: MovingTrack[]): A[] {
  const current = new Set(tracks.map((t) => t.albumId));
  const skip = current.size === 1 ? current : new Set<number | null>();
  return albums
    .filter((a) => !skip.has(a.id))
    .map((a) => ({ a, s: score(a, tracks) }))
    .sort((x, y) => y.s - x.s || x.a.title.localeCompare(y.a.title))
    .map((x) => x.a);
}
