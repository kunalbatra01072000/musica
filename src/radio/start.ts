import { openDb } from '../db/client';
import { loadCandidates } from '../db/repos/analysis';
import { getTracksByIds, type TrackRow, withoutRemixes } from '../db/repos/library';
import { centroid } from '../ml/embedding';
import { playTracks, addToQueue } from '../player/engine';
import { type PlayerState, usePlayer } from '../player/store';
import { create } from 'zustand';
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

// ---------- Autoplay ----------

/** Songs autoplay added to the queue (the queue marks them). */
export const useAutoplayed = create<{ ids: ReadonlySet<number> }>(() => ({ ids: new Set() }));
const AUTOPLAY_BATCH = 20;
let autoplaying = false;
/** Queue length when autoplay last added songs, so it adds once per run-out. */
let autoplayedAt = -1;

/**
 * Whether the queue is about to run out and autoplay should add songs: the last song is playing,
 * nothing repeats, no radio is topping up, and it isn't an audiobook or a recording.
 */
export function shouldAutoplay(s: PlayerState, radioActive: boolean): boolean {
  if (!s.autoplay || radioActive || s.repeat !== 'off' || !s.playing) return false;
  if (!s.queue.length || s.index !== s.queue.length - 1) return false;
  const cur = s.queue[s.index]!;
  return cur.id > 0 && !cur.longForm;
}

async function autoplay() {
  if (autoplaying) return;
  autoplaying = true;
  try {
    const db = await openDb();
    const { queue } = usePlayer.getState();
    autoplayedAt = queue.length;
    // Seeded by the last few songs that played.
    const seedTracks = queue.filter((t) => t.id > 0 && !t.longForm).slice(-5);
    const all = await loadCandidates(db);
    const seed = seedFrom(
      all,
      seedTracks.map((t) => t.id),
    );
    seed.ids = new Set(queue.map((t) => t.id));
    // loadCandidates leaves remixes out (they're never autoplayed).
    const order = radioOrder(seed, all, { limit: AUTOPLAY_BATCH * 2, spaceArtists: true });
    const tracks = (await getTracksByIds(db, order))
      .filter((t) => !t.longForm)
      .slice(0, AUTOPLAY_BATCH);
    if (!tracks.length) return;
    // Still at the end of the same queue (nothing was queued meanwhile)?
    if (usePlayer.getState().queue.length !== autoplayedAt) return;
    useAutoplayed.setState((a) => ({ ids: new Set([...a.ids, ...tracks.map((t) => t.id)]) }));
    addToQueue(tracks);
    autoplayedAt = usePlayer.getState().queue.length;
  } finally {
    autoplaying = false;
  }
}

usePlayer.subscribe((s, prev) => {
  if (s.context !== prev.context) useAutoplayed.setState({ ids: new Set() });
  if (
    shouldAutoplay(s, !!active && s.context === active.context) &&
    s.queue.length !== autoplayedAt
  )
    void autoplay().catch(() => undefined);
});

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
  const cands = await loadCandidates(
    db,
    tracks.map((t) => t.id),
  );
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
export function shufflePlay(list: TrackRow[], context: string): Promise<void> {
  // Shuffling a list of songs never deals out remixes (a list of only remixes still plays).
  const tracks = withoutRemixes(list);
  if (usePlayer.getState().smartShuffle && tracks.length > 2)
    return playSmartShuffle(tracks, context);
  return playTracks(tracks, 0, { shuffle: true, context });
}
