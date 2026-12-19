import { similarity } from '../ml/embedding';

export type Rng = () => number;

export interface Candidate {
  id: number;
  /** The track's credit ("A, B" is its own artist); used to space artists apart. */
  artistId: number | null;
  /** Every artist the track credits. */
  artistIds: number[];
  albumId: number | null;
  year: number | null;
  genres: string[];
  /** Encoded audio embedding, or null when the track hasn't been analysed. */
  vec: Int8Array | null;
}

export interface Seed {
  vec: Int8Array | null;
  artistIds: Set<number>;
  genres: Set<string>;
  year: number | null;
  /** Tracks that started the radio (they lead the queue and aren't repeated). */
  ids: Set<number>;
}

/** Mostly how it sounds, plus shared genres, artist and era. */
export function scoreCandidate(seed: Seed, c: Candidate): number {
  let tag = 0;
  if (seed.genres.size && c.genres.length) {
    const shared = c.genres.filter((g) => seed.genres.has(g)).length;
    tag += 0.6 * (shared / Math.max(seed.genres.size, c.genres.length));
  }
  if (c.artistIds.some((a) => seed.artistIds.has(a))) tag += 0.25;
  if (seed.year && c.year && Math.abs(seed.year - c.year) <= 5) tag += 0.15;
  if (seed.vec && c.vec) return 0.75 * similarity(seed.vec, c.vec) + 0.25 * tag;
  return tag * 0.8;
}

const artistOf = (c: Candidate) => c.artistId ?? -c.id;

/**
 * Picks `limit` tracks for a radio: best matches first, never the same artist within two songs
 * and at most `perArtist` times, lightly shuffled so it doesn't feel ranked.
 */
export function radioOrder(
  seed: Seed,
  candidates: Candidate[],
  opts: { limit?: number; perArtist?: number; rng?: Rng; spaceArtists?: boolean } = {},
): number[] {
  const limit = opts.limit ?? 50;
  // An artist's own radio can't spread artists apart.
  const spaced = opts.spaceArtists ?? true;
  const perArtist = spaced ? (opts.perArtist ?? 4) : Infinity;
  const rng = opts.rng ?? Math.random;
  const eligible = candidates.filter((c) => !seed.ids.has(c.id));
  let ranked = eligible
    .map((c) => ({ c, s: scoreCandidate(seed, c) }))
    .filter((x) => x.s > 0.05)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.c);
  // Nothing to go on (no analysis, tags or shared artist): play the rest of the library.
  if (!ranked.length) {
    ranked = eligible.slice();
    for (let i = ranked.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [ranked[i], ranked[j]] = [ranked[j]!, ranked[i]!];
    }
  }

  const counts = new Map<number, number>();
  const picked: Candidate[] = [];
  const waiting: Candidate[] = [];
  const fits = (c: Candidate) =>
    (counts.get(artistOf(c)) ?? 0) < perArtist &&
    (!spaced || !picked.slice(-2).some((p) => artistOf(p) === artistOf(c)));
  const take = (c: Candidate) => {
    picked.push(c);
    counts.set(artistOf(c), (counts.get(artistOf(c)) ?? 0) + 1);
  };
  for (const c of ranked) {
    if (picked.length >= limit) break;
    // Songs held back for artist spacing get the next free slot.
    const w = waiting.findIndex(fits);
    if (w >= 0) take(waiting.splice(w, 1)[0]!);
    if (picked.length >= limit) break;
    if (fits(c)) take(c);
    else if ((counts.get(artistOf(c)) ?? 0) < perArtist) waiting.push(c);
  }
  // Leftovers: spaced if possible, otherwise as they come.
  while (picked.length < limit && waiting.length) {
    const w = waiting.findIndex(fits);
    const c = waiting.splice(w >= 0 ? w : 0, 1)[0]!;
    if ((counts.get(artistOf(c)) ?? 0) < perArtist) take(c);
  }
  const out = picked.map((c) => c.id);
  for (let w = 0; w < out.length; w += 5) {
    const end = Math.min(out.length, w + 5);
    for (let i = end - 1; i > w; i--) {
      const j = w + Math.floor(rng() * (i - w + 1));
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
  }
  return out;
}

/**
 * Shuffle that flows: each next song is chosen at random among the closest-sounding few in a
 * lookahead window, avoiding the same artist back to back. Unanalysed songs mix in randomly.
 */
export function smartShuffle(items: Candidate[], rng: Rng = Math.random, window = 24): number[] {
  const pool = items.slice();
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  const out: number[] = [];
  let cur = pool.shift();
  while (cur) {
    out.push(cur.id);
    if (!pool.length) break;
    const from = cur;
    const scored = pool
      .slice(0, window)
      .map((c, i) => {
        let s = from.vec && c.vec ? similarity(from.vec, c.vec) : rng() * 0.3;
        if (from.artistId !== null && c.artistId === from.artistId) s -= 0.6;
        return { i, s };
      })
      .sort((a, b) => b.s - a.s);
    const top = scored.slice(0, 3);
    const pick = top[Math.floor(rng() * top.length)]!;
    cur = pool.splice(pick.i, 1)[0];
  }
  return out;
}
