import { openDb } from '../db/client';
import { loadCandidates } from '../db/repos/analysis';
import { getTracksByIds, type TrackRow } from '../db/repos/library';
import { centroid } from '../ml/embedding';
import { playTracks, addToQueue } from '../player/engine';
import { usePlayer } from '../player/store';
import { toast } from '../store/toast';
import { type Candidate, radioOrder, type Seed, smartShuffle } from './radio';

const RADIO_SUFFIX = ' Radio';
const BATCH = 40;

/** The seed of the radio that is playing, so it can keep going. */
let active: {
  context: string;
  seed: Seed;
  /** Restricts candidates (an artist radio keeps to that artist). */
  pool: (c: Candidate[]) => Candidate[];
  spaceArtists: boolean;
} | null = null;
let extending = false;

function seedFrom(all: Candidate[], seedIds: number[], artistIds: number[] = []): Seed {
  const set = new Set(seedIds);
  const seeds = all.filter((c) => set.has(c.id));
  const genres = new Map<string, number>();
  for (const s of seeds) for (const g of s.genres) genres.set(g, (genres.get(g) ?? 0) + 1);
  // Genres shared by a good part of the seed describe it best.
  const common = [...genres.entries()]
    .filter(([, n]) => n >= Math.max(1, seeds.length * 0.3))
    .map(([g]) => g);
  const years = seeds.map((s) => s.year).filter((y): y is number => !!y);
  return {
    vec: centroid(seeds.map((s) => s.vec).filter((v): v is Int8Array => !!v)),
    // An artist radio is about that artist; otherwise every seed artist counts.
    artistIds: new Set(artistIds.length ? artistIds : seeds.flatMap((s) => s.artistIds)),
    genres: new Set(common),
    year: years.length ? Math.round(years.reduce((a, b) => a + b, 0) / years.length) : null,
    ids: new Set(),
  };
}

/**
 * Starts a radio: the seed track (or a few from the album/artist) first, then songs that sound
 * alike, blended with shared genres and era. It keeps adding songs as the queue runs out.
 * With `artistId` it's that artist's radio: only their songs, in a flowing order.
 */
export async function startRadio(opts: {
  title: string;
  seedTracks: TrackRow[];
  artistId?: number;
  /** How many seed tracks lead the queue (default 1). */
  lead?: number;
}): Promise<void> {
  const db = await openDb();
  const only = opts.artistId;
  const pool = (cands: Candidate[]) =>
    only === undefined ? cands : cands.filter((c) => c.artistIds.includes(only));
  const all = pool(await loadCandidates(db));
  const seedIds = opts.seedTracks.map((t) => t.id);
  const seed = seedFrom(all, seedIds, only !== undefined ? [only] : []);
  const lead = opts.seedTracks.slice(0, opts.lead ?? 1);
  seed.ids = new Set(lead.map((t) => t.id));
  const spaceArtists = only === undefined;
  const order = radioOrder(seed, all, { limit: BATCH, spaceArtists });
  if (!order.length && !lead.length) {
    toast('Not enough music for a radio yet', 'radio');
    return;
  }
  const tracks = await getTracksByIds(db, order);
  const context = `${opts.title}${RADIO_SUFFIX}`;
  for (const t of tracks) seed.ids.add(t.id);
  active = { context, seed, pool, spaceArtists };
  await playTracks([...lead, ...tracks], 0, { shuffle: false, context });
  if (!all.some((c) => c.vec))
    toast('Tip: analyse your library in Settings for radios that really sound alike', 'sparkles');
}

/** Tops up the radio queue when it gets close to the end. */
async function extend() {
  if (!active || extending) return;
  extending = true;
  try {
    const db = await openDb();
    const queued = new Set(usePlayer.getState().queue.map((t) => t.id));
    for (const id of queued) active.seed.ids.add(id);
    const order = radioOrder(active.seed, active.pool(await loadCandidates(db)), {
      limit: BATCH,
      spaceArtists: active.spaceArtists,
    });
    if (!order.length) {
      // Everything has played once: allow repeats, still in a fresh order.
      active.seed.ids = new Set();
      return;
    }
    const tracks = await getTracksByIds(db, order);
    for (const t of tracks) active.seed.ids.add(t.id);
    addToQueue(tracks);
  } finally {
    extending = false;
  }
}

usePlayer.subscribe((s) => {
  if (!active) return;
  if (s.context !== active.context) {
    active = null;
    return;
  }
  if (s.queue.length - s.index <= 4) void extend();
});

// ---------- Smart shuffle ----------

/** Orders tracks so each song flows into the next (falls back to random for unanalysed songs). */
export async function smartShuffleTracks(tracks: TrackRow[]): Promise<TrackRow[]> {
  const db = await openDb();
  const cands = await loadCandidates(db, tracks.map((t) => t.id));
  const byId = new Map(tracks.map((t) => [t.id, t]));
  return smartShuffle(cands)
    .map((id) => byId.get(id))
    .filter((t): t is TrackRow => !!t);
}

/** Plays a list in "smart shuffle" order. */
export async function playSmartShuffle(tracks: TrackRow[], context: string): Promise<void> {
  if (!tracks.length) return;
  const ordered = await smartShuffleTracks(tracks);
  await playTracks(ordered, 0, { shuffle: false, context: `${context} · Smart shuffle` });
}

/** Every "Shuffle" button: smart shuffle when it's on (and worth it), plain shuffle otherwise. */
export function shufflePlay(tracks: TrackRow[], context: string): Promise<void> {
  if (usePlayer.getState().smartShuffle && tracks.length > 2) return playSmartShuffle(tracks, context);
  return playTracks(tracks, 0, { shuffle: true, context });
}
