import type { Rhythm, Segment } from './analyze';

/**
 * Turns analysed songs into a remix plan: running order, which part of each song plays, tempo
 * rides so neighbours lock together (keys are never moved: it changes how singers sound), and DJ transitions (bass-swap blends, filter
 * sweeps, echo-outs, mashup bridges with separated parts, risers). Pure and deterministic for a
 * seed; the native renderer (MusicaStudio.renderMix) plays the plan.
 */
export const PLAN_VERSION = 1;
/** Most a song is sped up / slowed down for a beat-matched transition (each side). */
export const MAX_STRETCH = 0.08;

export interface RemixSong {
  id: number;
  title: string;
  artist: string | null;
  /** Library-relative audio file. */
  path: string;
  rhythm: Rhythm;
  /** Separated parts (relative paths) when the song is prepared for karaoke. */
  stems?: { vocals: string; instrumental: string } | null;
  /** Singing per bar (0..1), from the vocals part or timed lyrics. */
  vocal?: number[] | null;
  /** Chorus spans from synced lyrics (s). */
  lyricChorus?: [number, number][];
  /** "Sounds like" embedding. */
  embedding?: ArrayLike<number> | null;
  plays: number;
  favorite: boolean;
  /** Shown while the song plays in the mix (evolution: "2012 · Red"). */
  caption?: string;
}

/**
 * How a remix is made beyond its songs: kept with the plan, so Remix again makes the same kind
 * of take. All optional; a plain DJ mix has none.
 */
export interface Recipe {
  /**
   * medley: just the hooks, fast cuts. edit: one song re-arranged on its bars. weekly: what you
   * played most this week (one is kept; a new one replaces it). versus: one song's vocals over
   * another's instrumental, the whole way through (A vs B).
   */
  mode?: 'medley' | 'edit' | 'weekly' | 'versus';
  /** Decade megamix (a medley): the decade's most played songs, oldest first ("2010"). */
  decade?: number;
  /** Edits: an extended mix, a radio edit, or an endless-feeling loop. */
  edit?: 'extended' | 'radio' | 'loop';
  /** Loop edits: about how long (minutes). */
  minutes?: number;
  /** The shape of the mix over time (Classic when missing). */
  journey?: Journey;
  /** Workout: running cadence the run block aims for (steps / beats per minute). */
  cadence?: number;
  /** DJ tricks (drop swaps, stutter rolls, loop-outs): none when missing. */
  tricks?: 'some' | 'lots';
  /**
   * Slowed + reverb / Sped up (these change pitch: an explicit opt-in) or Lo-fi, applied to
   * the finished plan (sound.ts).
   */
  sound?: 'slowed' | 'spedup' | 'lofi';
}

/** workout: a tempo ramp to a cadence; party: an early, long peak; sleep: winding down. */
export type Journey = 'workout' | 'party' | 'sleep';

/** Running cadences offered (steps per minute). */
export const CADENCES = [140, 150, 155, 160, 165, 170, 175, 180, 185];
export const DEFAULT_CADENCE = 165;

export interface PlanOptions {
  seed: number;
  /** Play the songs in the given order (always for evolution). */
  keepOrder: boolean;
  kind: 'mix' | 'evolution' | 'album';
  /** Remix length: scales the time each song gets (1 = the default length). */
  scale?: number;
  recipe?: Recipe;
  /** What this build's renderer can play (MusicaStudio.mixFeatures): tape clips for brakes. */
  features?: { tape?: boolean };
}

/** [timeline seconds, value] breakpoints, linear in between (cutoffs: in log frequency). */
export type Lane = [number, number][];

export type Part = 'mix' | 'vocals' | 'instrumental';

export interface Clip {
  /** Index into plan.songs. */
  song: number;
  part: Part;
  /** Library-relative file for this part. */
  path: string;
  /** Source span (s). */
  from: number;
  to: number;
  /** Timeline start (s). */
  at: number;
  /** Playback speed by source position: [source s, rate], linear in between. */
  rate: [number, number][];
  /** Loudness match (linear). */
  gain: number;
  vol: Lane;
  /** High-pass cutoff Hz (20 = open). */
  hp: Lane;
  /** Low-pass cutoff Hz (20000 = open). */
  lp: Lane;
  /** Low-shelf gain dB at 200 Hz (0 = flat, -30 = bass gone). */
  bass: Lane;
  /** Echo send 0..1. */
  echo: Lane;
  /** Echo delay (s): 3/4 of a beat at this point of the mix. */
  echoDelay: number;
  /** Reverb send 0..1 (renderers with "reverb"). */
  reverb?: Lane;
  /** Key shift (semitones): only the opt-in Slowed / Sped up sounds set it. */
  semitones?: number;
  /**
   * Tape playback (renderers with "tape"): reads from `from` at `speed` (timeline keyed, pitch
   * follows speed, may stop or reverse) for `len` seconds; `rate` is unused.
   */
  tape?: boolean;
  speed?: Lane;
  len?: number;
}

export interface Fx {
  /** crackle: vinyl crackle (renderers with "crackle"). */
  type: 'riser' | 'impact' | 'crackle';
  at: number;
  length: number;
  gain: number;
}

export type TransitionKind =
  | 'blend'
  | 'filter'
  | 'echo'
  | 'mashup'
  | 'acapella'
  | 'fade'
  /** DJ trick: the outgoing song's build-up rolls into the next song's drop instead of its own. */
  | 'dropswap'
  /** DJ trick: the outgoing song loops its last bar, filtering away under the next song. */
  | 'loopout'
  /** DJ trick (tape builds): the outgoing song grinds to a halt like a stopped turntable. */
  | 'brake'
  /** DJ trick (tape builds): the outgoing song is spun backwards, then the next one drops. */
  | 'spinback';

/** Cuts on a downbeat: the next song starts where the last one stops (no overlap). */
const isCut = (k: TransitionKind | 'start') =>
  k === 'echo' || k === 'dropswap' || k === 'brake' || k === 'spinback';

export interface Chapter {
  song: number;
  trackId: number;
  title: string;
  artist: string | null;
  caption?: string;
  at: number;
  /** How this song came in ('cut': a section of the same song, in an edit). */
  transition: TransitionKind | 'start' | 'cut';
}

export interface RemixPlan {
  version: number;
  kind: PlanOptions['kind'];
  seed: number;
  /** PlanOptions.scale (missing in older plans: 1). */
  scale?: number;
  /** PlanOptions.recipe, when there is one. */
  recipe?: Recipe;
  /** The length (s) the maker promised; the scale was fitted to it (missing in older plans). */
  target?: number;
  duration: number;
  /** Track ids in play order. */
  order: number[];
  clips: Clip[];
  fx: Fx[];
  chapters: Chapter[];
}

// ---------- Small helpers ----------

export function rng(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** Camelot wheel position (1..12) of a key. */
export function camelot(key: number, minor: boolean): number {
  const major = minor ? (key + 3) % 12 : key;
  return ((((major * 7) % 12) + 7) % 12) + 1;
}

/** Harmonic distance on the Camelot wheel: 0 same key, 1 neighbour/relative, ≥2 clashes more. */
export function keyDistance(k1: number, m1: boolean, k2: number, m2: boolean): number {
  const a = camelot(k1, m1);
  const b = camelot(k2, m2);
  const d = Math.min((a - b + 12) % 12, (b - a + 12) % 12);
  return d + (m1 === m2 ? 0 : 1);
}

/** Beat ratio k (B's beat = k of A's beats) that best matches B's tempo to A's, and the gap. */
export function tempoMatch(bpmA: number, bpmB: number): { k: number; gap: number } {
  let best = { k: 1, gap: Infinity };
  for (const k of [0.5, 1, 2]) {
    const gap = Math.abs(Math.log((k * bpmB) / bpmA));
    if (gap < best.gap) best = { k, gap };
  }
  return best;
}

/** Each side stretches up to MAX_STRETCH, so the pair can bridge about twice that. */
export const beatMatchable = (gap: number) => gap <= Math.log(1 + 2 * MAX_STRETCH);

/** Timeline seconds to play source [s0, s1] with the rate breakpoints (exact for linear ramps). */
export function playTime(rate: [number, number][], s0: number, s1: number): number {
  if (s1 <= s0) return 0;
  if (!rate.length) return s1 - s0;
  const at = (s: number) => {
    if (s <= rate[0]![0]) return rate[0]![1];
    for (let i = 1; i < rate.length; i++) {
      const [x1, y1] = rate[i]!;
      if (s <= x1) {
        const [x0, y0] = rate[i - 1]!;
        return x1 > x0 ? y0 + ((y1 - y0) * (s - x0)) / (x1 - x0) : y1;
      }
    }
    return rate[rate.length - 1]![1];
  };
  const cuts = [s0, ...rate.map(([x]) => x).filter((x) => x > s0 && x < s1), s1];
  let t = 0;
  for (let i = 1; i < cuts.length; i++) {
    const a = cuts[i - 1]!;
    const b = cuts[i]!;
    const ra = at(a);
    const rb = at(b);
    t += Math.abs(rb - ra) < 1e-9 ? (b - a) / ra : ((b - a) / (rb - ra)) * Math.log(rb / ra);
  }
  return t;
}

// ---------- Per-song preparation ----------

interface Prep {
  i: number;
  song: RemixSong;
  bpm: number;
  bars: number[];
  nBars: number;
  /** Usable beat grid (beat-matched transitions possible). */
  grid: boolean;
  steady: boolean;
  hook: Segment;
  hookScore: number;
  /**
   * Where a later chorus drops (bar), after a build-up following the hook: a drop swap cuts there
   * to the next song's hook. Null when the song has none.
   */
  dropAt: number | null;
  /** How much of the mix this song deserves (≈0.7..1.4). */
  weight: number;
  /** Loudness + tempo + hook energy, 0..1 within the set. */
  intensity: number;
  key: number;
  minor: boolean;
  keyConf: number;
  gain: number;
  /** Playback speed through the body of the song (journeys ride songs toward a tempo). */
  base: number;
}

function barStart(p: Prep, k: number): number {
  if (k <= 0) return p.bars[0] ?? 0;
  if (k < p.nBars) return p.bars[k]!;
  const len = 240 / p.bpm;
  return Math.min(p.song.rhythm.duration, p.bars[p.nBars - 1]! + (k - p.nBars + 1) * len);
}

const barsSeconds = (p: Prep, a: number, b: number) => barStart(p, b) - barStart(p, a);

function lyricCover(p: Prep, s: Segment): number {
  const spans = p.song.lyricChorus ?? [];
  if (!spans.length) return 0;
  const a = barStart(p, s.start);
  const b = barStart(p, s.end);
  let covered = 0;
  for (const [x, y] of spans) covered += Math.max(0, Math.min(b, y) - Math.max(a, x));
  return b > a ? clamp(covered / (b - a), 0, 1) : 0;
}

const vocalIn = (p: Prep, a: number, b: number) => {
  const v = p.song.vocal;
  if (!v?.length) return null;
  return mean(v.slice(a, b));
};

function prepare(songs: RemixSong[]): Prep[] {
  const loud = songs.map((s) => s.rhythm.loudness);
  const target = [...loud].sort((a, b) => a - b)[Math.floor(loud.length / 2)]! - 1;
  const maxPlays = Math.max(1, ...songs.map((s) => s.plays));
  const preps = songs.map((song, i): Prep => {
    const r = song.rhythm;
    let bars = r.bars;
    const grid = bars.length >= 8 && r.bpm > 40;
    const bpm = grid ? r.bpm : 120;
    if (!grid) {
      // No usable grid (ambient, spoken): 2-second pseudo bars for placement only.
      bars = Array.from({ length: Math.floor(r.duration / 2) }, (_, k) => k * 2);
    }
    const p: Prep = {
      i,
      song,
      bpm,
      bars,
      nBars: bars.length,
      grid,
      steady: grid && r.steady,
      hook: {
        start: 0,
        end: Math.min(bars.length, 8),
        label: 'chorus',
        energy: 0.5,
        repeat: 0.5,
        hook: 0.5,
      },
      hookScore: 0,
      dropAt: null,
      weight: 1,
      intensity: 0.5,
      key: r.key,
      minor: r.minor,
      keyConf: r.keyConfidence,
      gain: Math.pow(10, clamp(target - r.loudness, -9, 9) / 20),
      base: 1,
    };
    const segs = grid ? r.segments.filter((s) => s.end - s.start >= 4) : [];
    let best: Segment | null = null;
    let bestScore = -Infinity;
    for (const s of segs) {
      const v = vocalIn(p, s.start, s.end);
      const score =
        s.hook + 0.4 * lyricCover(p, s) + (v === null ? 0 : 0.15 * v) - (s.start < 4 ? 0.2 : 0);
      if (score > bestScore) {
        bestScore = score;
        best = s;
      }
    }
    if (best) {
      p.hook = best;
      p.hookScore = clamp(bestScore, 0, 1.5);
      const hook = best;
      const next = segs.find(
        (s, k) =>
          s.label === 'chorus' &&
          s.start >= hook.end + 4 &&
          s.start - hook.start <= 40 &&
          k > 0 &&
          segs[k - 1]!.end === s.start &&
          (segs[k - 1]!.label === 'build' || segs[k - 1]!.energy < s.energy),
      );
      p.dropAt = next?.start ?? null;
    } else {
      const mid = Math.floor(bars.length / 2);
      p.hook = { ...p.hook, start: Math.max(0, mid - 4), end: Math.min(bars.length, mid + 4) };
    }
    p.weight = clamp(
      0.7 + 0.35 * (song.plays / maxPlays) + (song.favorite ? 0.2 : 0) + 0.25 * p.hookScore,
      0.7,
      1.4,
    );
    return p;
  });
  // Intensity: loudness, tempo and how hard the hook hits, relative to the set.
  const norm = (xs: number[]) => {
    const lo = Math.min(...xs);
    const hi = Math.max(...xs);
    return xs.map((x) => (hi - lo > 1e-6 ? (x - lo) / (hi - lo) : 0.5));
  };
  const l = norm(preps.map((p) => p.song.rhythm.loudness));
  const t = norm(preps.map((p) => Math.log(p.bpm < 90 ? p.bpm * 2 : p.bpm)));
  const h = norm(preps.map((p) => p.hook.energy));
  preps.forEach((p, i) => (p.intensity = 0.4 * l[i]! + 0.3 * t[i]! + 0.3 * h[i]!));
  return preps;
}

// ---------- Ordering ----------

/** How far apart two songs' keys are (1 when unsure). Clashing keys get gentler transitions. */
function keyFit(a: Prep, b: Prep, style: Style = DEFAULT_STYLE): number {
  if (a.keyConf < 0.15 || b.keyConf < 0.15) return 1;
  // Party: two hours clockwise on the Camelot wheel is the DJs' "energy boost", a wanted lift.
  if (
    style.journey === 'party' &&
    a.minor === b.minor &&
    (camelot(b.key, b.minor) - camelot(a.key, a.minor) + 12) % 12 === 2
  )
    return 1;
  return keyDistance(a.key, a.minor, b.key, b.minor);
}

function similarity(a: Prep, b: Prep): number | null {
  const x = a.song.embedding;
  const y = b.song.embedding;
  if (!x || !y || x.length !== y.length) return null;
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < x.length; i++) {
    ab += x[i]! * y[i]!;
    aa += x[i]! * x[i]!;
    bb += y[i]! * y[i]!;
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : null;
}

function pairCost(a: Prep, b: Prep, style: Style = DEFAULT_STYLE): number {
  const { gap } = tempoMatch(a.bpm, b.bpm);
  const tempo =
    a.grid && b.grid ? (beatMatchable(gap) ? gap / Math.log(1 + 2 * MAX_STRETCH) : 2 + gap) : 1;
  const key = keyFit(a, b, style) * 0.35;
  const energy = Math.abs(a.intensity - b.intensity) * 0.5;
  const sim = similarity(a, b);
  return tempo + key + energy + (sim === null ? 0.3 : (1 - sim) * 0.6);
}

/** Energy arc: warm up, peak around three quarters in, ease off at the end. */
export const arc = (pos: number) =>
  pos < 0.75 ? 0.3 + 0.7 * (pos / 0.75) : 1 - 0.4 * ((pos - 0.75) / 0.25);

/** The energy a journey wants at a point of the mix (0..1 of the way through). */
export function journeyArc(journey: Journey | undefined, pos: number): number {
  if (journey === 'party')
    return pos < 0.35 ? 0.5 + 0.5 * (pos / 0.35) : pos < 0.9 ? 1 : 1 - 1.5 * (pos - 0.9);
  if (journey === 'sleep') return 0.7 - 0.65 * pos;
  if (journey === 'workout')
    return pos < 0.15 ? 0.45 + 0.45 * (pos / 0.15) : pos < 0.85 ? 1 : 1 - 3.5 * (pos - 0.85);
  return arc(pos);
}

/**
 * The tempo a journey wants (BPM, counting half and double time as the same pulse), or null.
 * Workout: warm up from ¾ of the cadence, hold it, cool down to about ⅔. Sleep: from a
 * relaxed walk to resting heart rate.
 */
export function journeyTempo(
  journey: Journey | undefined,
  pos: number,
  cadence = DEFAULT_CADENCE,
): number | null {
  if (journey === 'workout') {
    if (pos < 0.15) return cadence * (0.75 + 0.25 * (pos / 0.15));
    if (pos < 0.85) return cadence;
    return cadence * (1 - 0.35 * ((pos - 0.85) / 0.15));
  }
  if (journey === 'sleep') return 100 - 30 * pos;
  return null;
}

/** A tempo counted at the half / double time nearest a target (an 80 BPM groove runs at 160). */
export function pulse(bpm: number, target: number): number {
  return [bpm / 2, bpm, bpm * 2].reduce((best, x) =>
    Math.abs(Math.log(x / target)) < Math.abs(Math.log(best / target)) ? x : best,
  );
}

/** How far a song's tempo is from what the journey wants there (0 when it doesn't care). */
function tempoMiss(p: Prep, pos: number, style: Style): number {
  const want = journeyTempo(style.journey, pos, style.cadence);
  if (want === null || !p.grid) return want === null ? 0 : 0.3;
  return Math.abs(Math.log(pulse(p.bpm, want) / want));
}

export function orderSongs(
  preps: Prep[],
  random: () => number,
  style: Style = DEFAULT_STYLE,
): number[] {
  const n = preps.length;
  const want = (pos: number) => journeyArc(style.journey, pos);
  if (n <= 2)
    return preps
      .map((p) => p.i)
      .sort((a, b) =>
        style.journey === 'sleep'
          ? preps[b]!.intensity - preps[a]!.intensity
          : preps[a]!.intensity - preps[b]!.intensity,
      );
  // A little seeded noise so "Remix again" explores other good orders.
  const cost = preps.map((a) =>
    preps.map((b) => (a === b ? 0 : pairCost(a, b, style) * (0.92 + 0.16 * random()))),
  );
  // Journeys with a tempo curve weigh it heavily: a workout must hold its cadence.
  const tempoW = style.journey === 'workout' ? 6 : style.journey === 'sleep' ? 2 : 0;
  const fit = (j: number, pos: number) =>
    1.2 * Math.abs(preps[j]!.intensity - want(pos)) + tempoW * tempoMiss(preps[j]!, pos, style);
  const total = (o: number[]) => {
    let c = 0;
    for (let k = 0; k < n; k++) {
      if (k) c += cost[o[k - 1]!]![o[k]!]!;
      c += fit(o[k]!, k / (n - 1));
    }
    return c;
  };
  let best: number[] = [];
  let bestCost = Infinity;
  for (let start = 0; start < n; start++) {
    const order = [start];
    const left = new Set(preps.map((p) => p.i).filter((i) => i !== start));
    while (left.size) {
      const last = order[order.length - 1]!;
      const pos = order.length / (n - 1);
      let pick = -1;
      let pc = Infinity;
      for (const j of left) {
        const c = cost[last]![j]! + fit(j, pos);
        if (c < pc) {
          pc = c;
          pick = j;
        }
      }
      order.push(pick);
      left.delete(pick);
    }
    const c = total(order);
    if (c < bestCost) {
      bestCost = c;
      best = order;
    }
  }
  // 2-opt / swap refinement.
  for (let iter = 0, stale = 0; iter < 4000 && stale < 600; iter++) {
    const i = Math.floor(random() * n);
    const j = Math.floor(random() * n);
    if (i === j) continue;
    const cand = best.slice();
    if (random() < 0.5) {
      const [a, b] = i < j ? [i, j] : [j, i];
      cand.splice(a, b - a + 1, ...cand.slice(a, b + 1).reverse());
    } else {
      [cand[i], cand[j]] = [cand[j]!, cand[i]!];
    }
    const c = total(cand);
    if (c < bestCost - 1e-9) {
      best = cand;
      bestCost = c;
      stale = 0;
    } else stale++;
  }
  return best;
}

// ---------- Transitions ----------

interface Transition {
  kind: TransitionKind;
  /** Beat ratio (B beat = k A beats); 1 when not beat-matched. */
  k: number;
  /** Overlap length in A's bars and in B's bars. */
  barsA: number;
  barsB: number;
  /** Mix tempo during the overlap relative to each song's own tempo. */
  rateA: number;
  rateB: number;
  riser: boolean;
  /** Stutter roll on the outgoing song's last bar (cuts on the downbeat only). */
  roll?: boolean;
}

/** Per-remix choices that shape order, transitions and windows (from the recipe). */
interface Style {
  medley: boolean;
  journey?: Journey;
  cadence?: number;
  /** 0 none, 1 some, 2 lots of DJ tricks. */
  tricks?: number;
  /** Stutter rolls left to use (each costs about ten tiny clips to render). */
  rolls?: number;
  /** The renderer plays tape clips (brakes, spin-backs). */
  tape?: boolean;
  /** Seconds a song gets at this length (a drop swap only plays on to the drop when it fits). */
  budget?: (p: Prep) => number;
}

const DEFAULT_STYLE: Style = { medley: false };

function pickTransition(
  a: Prep,
  b: Prep,
  keyDist: number,
  recent: TransitionKind[],
  random: () => number,
  /** < 1 for short remixes: overlaps shrink with it. */
  tight = 1,
  style: Style = DEFAULT_STYLE,
): Transition {
  const base: Transition = {
    kind: 'echo',
    k: 1,
    barsA: 0,
    barsB: 0,
    rateA: 1,
    rateB: 1,
    riser: false,
  };
  const sleep = style.journey === 'sleep';
  const riser =
    !sleep &&
    (b.hook.energy - a.hook.energy > 0.25 ||
      (b.intensity > 0.75 && random() < (style.journey === 'party' ? 0.85 : 0.5)));
  // Winding down: long crossfades where beats can't be matched, never a hard echo cut.
  const away = (): Transition => (sleep ? { ...base, kind: 'fade' } : { ...base, riser });
  if (!a.grid || !b.grid) return { ...base, kind: 'fade', riser: false };
  // Journeys ride songs toward a tempo: match the beats at the speeds they play at.
  const { k, gap } = tempoMatch(a.bpm * a.base, b.bpm * b.base);
  if (!beatMatchable(gap)) return away();
  const mid = Math.sqrt(a.bpm * a.base * b.bpm * b.base * k);
  const rateA = mid / a.bpm;
  const rateB = mid / (b.bpm * k);
  if (Math.abs(rateA - 1) > MAX_STRETCH + 1e-9 || Math.abs(rateB - 1) > MAX_STRETCH + 1e-9)
    return away();
  const both = a.steady && b.steady;
  const stems = !!a.song.stems && !!b.song.stems;
  const used = (t: TransitionKind) => recent.slice(-2).includes(t);
  const pick = (kind: TransitionKind, barsA: number, maxSec: number): Transition => {
    // Long blends only where bars are short; keep whole bars on both sides (B's bar = k of A's).
    const barSec = 240 / a.bpm;
    const minBars = tight < 0.7 ? 2 : 4;
    let bA = barsA;
    while (bA > minBars && bA * barSec > maxSec * tight) bA /= 2;
    while (bA > 2 && (bA / k) % 1 !== 0) bA -= 1;
    return {
      kind,
      k,
      barsA: bA,
      barsB: Math.max(1, Math.round(bA / k)),
      rateA,
      rateB,
      riser: riser && kind !== 'blend',
    };
  };
  if (style.medley) {
    // Hook to hook: mostly echo throws onto the next downbeat, sometimes a quick blend.
    if (keyDist <= 1 && !used('blend') && random() < 0.4) return pick('blend', 4, 8);
    return { ...base, riser: false };
  }
  if (sleep) {
    // Long, smooth blends only (no mashups, risers or echo throws).
    if (keyDist <= 2) return pick('blend', 16, 32);
    return { ...base, kind: 'fade' };
  }
  if (stems && keyDist <= 1) {
    if (!used('mashup') && random() < 0.75) return pick('mashup', 8, 20);
    if (!used('acapella') && random() < 0.6) return pick('acapella', 8, 20);
  }
  if (
    keyDist <= 1 &&
    !(used('blend') && recent.slice(-2).every((t) => t === 'blend') && random() < 0.5)
  )
    return pick('blend', both ? 16 : 8, 24);
  if (keyDist <= 2)
    return (style.tricks ?? 0) > 0 && a.steady && random() < 0.5
      ? pick('loopout', 4, 12)
      : pick('filter', both ? 8 : 4, 16);
  return random() < 0.5 ? pick('filter', 4, 12) : { ...base, riser };
}

/** pickTransition plus the DJ tricks: drop swaps and stutter rolls into hard cuts. */
function chooseTransition(
  a: Prep,
  b: Prep,
  keyDist: number,
  recent: TransitionKind[],
  random: () => number,
  tight = 1,
  style: Style = DEFAULT_STYLE,
): Transition {
  const tricks = style.journey === 'sleep' ? 0 : (style.tricks ?? 0);
  const rollsLeft = () => (style.rolls ?? 0) > 0;
  if (
    tricks > 0 &&
    !style.medley &&
    a.dropAt !== null &&
    (!style.budget ||
      (barsSeconds(a, a.hook.start, a.dropAt) >= style.budget(a) * 0.5 &&
        barsSeconds(a, a.hook.start, a.dropAt) <= style.budget(a) * 1.4)) &&
    a.steady &&
    b.grid &&
    rollsLeft() &&
    !recent.slice(-2).includes('dropswap') &&
    random() < (tricks > 1 ? 0.7 : 0.4)
  ) {
    style.rolls! -= 1;
    return {
      kind: 'dropswap',
      k: 1,
      barsA: 0,
      barsB: 0,
      rateA: 1,
      rateB: 1,
      riser: true,
      roll: true,
    };
  }
  const t = pickTransition(a, b, keyDist, recent, random, tight, style);
  if (
    tricks > 0 &&
    t.kind === 'echo' &&
    style.tape &&
    a.grid &&
    random() < (tricks > 1 ? 0.5 : 0.3)
  )
    return { ...t, kind: random() < 0.5 ? 'brake' : 'spinback', riser: false };
  if (
    tricks > 0 &&
    t.kind === 'echo' &&
    a.steady &&
    rollsLeft() &&
    random() < (tricks > 1 ? 0.6 : 0.35)
  ) {
    style.rolls! -= 1;
    return { ...t, roll: true };
  }
  return t;
}

// ---------- Windows (which part of each song plays) ----------

interface Window {
  in: number;
  out: number;
  /** Bars at the start overlapping the previous song, and at the end overlapping the next. */
  entry: number;
  exit: number;
  /** For acapella entries the hook starts at `in`. */
}

/** Seconds each song gets at the default length, by song count. */
const baseSeconds = (n: number) => (n <= 2 ? 110 : n === 3 ? 85 : n <= 6 ? 62 : n <= 12 ? 46 : 34);

function budgetSeconds(n: number, p: Prep, scale: number): number {
  return baseSeconds(n) * scale * p.weight;
}

function chooseWindow(
  p: Prep,
  entry: number,
  exit: number,
  entryKind: TransitionKind | 'start',
  budget: number,
  medley = false,
  /** A drop swap out: play on to this bar (where the song's own drop would land). */
  endAt: number | null = null,
): Window {
  const { start: hs } = p.hook;
  let he = p.hook.end;
  if (medley) {
    // Just the hook: 8 to 16 bars of it, with the overlaps around it.
    he = Math.min(p.nBars, Math.max(hs + 8, Math.min(he, hs + 16)));
    const lo =
      entryKind === 'blend' || entryKind === 'filter' || entryKind === 'loopout'
        ? Math.max(0, hs - entry)
        : hs;
    const hi = Math.min(p.nBars, he + exit);
    let en = hs - lo;
    let ex = hi - he;
    while (en + ex > hi - lo && (en > 2 || ex > 2)) {
      if (ex >= en) ex = Math.max(2, ex - 2);
      else en = Math.max(2, en - 2);
    }
    return { in: lo, out: hi, entry: en, exit: ex };
  }
  // Short remixes play just the start of the hook.
  while (endAt === null && he - hs > 4 && barsSeconds(p, hs, he) > budget * 0.7)
    he = hs + Math.max(4, Math.round((he - hs) / 2));
  let lo: number;
  if (entryKind === 'acapella') lo = hs;
  else if (isCut(entryKind) || entryKind === 'fade' || entryKind === 'start') lo = hs;
  else lo = Math.max(0, hs - entry);
  let hi = endAt ?? Math.min(p.nBars, he + exit);
  // Grow toward the budget: earlier (the build into the hook) or later (more of the song),
  // whichever adds the more energetic, hook-like music. Acapella entries can't start earlier.
  const added = (a: number, b: number) => {
    const e = mean(p.song.rhythm.energy.slice(a, b));
    const chorus = p.song.rhythm.segments.some(
      (s) => s.label === 'chorus' && s.start < b && s.end > a,
    )
      ? 0.3
      : 0;
    return e + chorus;
  };
  for (let guard = 0; guard < 16; guard++) {
    const have = barsSeconds(p, lo, hi);
    if (have >= budget) break;
    const step = 8;
    const canBefore = entryKind !== 'acapella' && entryKind !== 'dropswap' && lo > 0;
    const canAfter = hi < (endAt ?? p.nBars);
    if (!canBefore && !canAfter) break;
    const before = canBefore
      ? added(Math.max(0, lo - step), lo) + (entryKind === 'start' ? 0.2 : 0)
      : -1;
    const after = canAfter ? added(hi, Math.min(p.nBars, hi + step)) : -1;
    const next =
      before >= after
        ? { lo: Math.max(0, lo - step), hi }
        : { lo, hi: Math.min(p.nBars, hi + step) };
    if (barsSeconds(p, next.lo, next.hi) > budget * 1.35 && have >= budget * 0.6) break;
    lo = next.lo;
    hi = next.hi;
  }
  // A short intro before the chosen start is worth playing when the mix starts here.
  if (entryKind === 'start' && lo > 0 && lo <= 4) lo = 0;
  // Entry and exit zones must not overlap.
  const room = hi - lo;
  let en =
    entryKind === 'acapella'
      ? entry
      : isCut(entryKind) || entryKind === 'fade' || entryKind === 'start'
        ? 0
        : entry;
  let ex = exit;
  while (en + ex > room && (en > 2 || ex > 2)) {
    if (ex >= en) ex = Math.max(2, ex - 2);
    else en = Math.max(2, en - 2);
  }
  return { in: lo, out: hi, entry: en, exit: ex };
}

// ---------- Plan ----------

interface Placed {
  p: Prep;
  w: Window;
  /** Rate breakpoints by source time. */
  rate: [number, number][];
  /** Timeline time of source position `barStart(w.in)`. */
  anchor: number;
}

const OPEN_HP = 20;
const OPEN_LP = 20000;
const BASS_CUT = -30;

function emptyClip(pl: Placed, part: Part, from: number, to: number): Clip {
  const path =
    part === 'mix'
      ? pl.p.song.path
      : part === 'vocals'
        ? pl.p.song.stems!.vocals
        : pl.p.song.stems!.instrumental;
  return {
    song: pl.p.i,
    part,
    path,
    from: r3(from),
    to: r3(to),
    at: r3(timeAt(pl, from)),
    rate: pl.rate,
    gain: r3(pl.p.gain),
    vol: [],
    hp: [],
    lp: [],
    bass: [],
    echo: [],
    echoDelay: 0.375,
  };
}

/** Timeline time of a source position of a placed song. */
function timeAt(pl: Placed, s: number): number {
  const s0 = barStart(pl.p, pl.w.in);
  return s >= s0 ? pl.anchor + playTime(pl.rate, s0, s) : pl.anchor - playTime(pl.rate, s, s0);
}

function rateCurve(p: Prep, w: Window, rIn: number, rOut: number, base = 1): [number, number][] {
  const s = (k: number) => barStart(p, k);
  const a = w.in;
  const b = w.in + w.entry;
  const c = w.out - w.exit;
  const d = w.out;
  if (Math.abs(rIn - base) < 1e-6 && Math.abs(rOut - base) < 1e-6)
    return [[r3(s(a)), Math.round(base * 10000) / 10000]];
  const ramp = 4;
  const pts: [number, number][] = [
    [s(a), rIn],
    [s(b), rIn],
  ];
  if (c - b >= 2 * ramp) {
    pts.push([s(b + ramp), base], [s(c - ramp), base]);
  }
  pts.push([s(c), rOut], [s(d), rOut]);
  return pts.map(([x, y]) => [r3(x), Math.round(y * 10000) / 10000]);
}

export function planRemix(songs: RemixSong[], opts: PlanOptions): RemixPlan {
  if (!songs.length) throw new Error('No songs to remix');
  const random = rng(opts.seed);
  const scale = opts.scale ?? 1;
  const preps = prepare(songs);
  const recipe = opts.recipe;
  const style: Style = {
    medley: recipe?.mode === 'medley',
    journey: recipe?.journey,
    cadence: recipe?.cadence ?? DEFAULT_CADENCE,
    tricks: recipe?.tricks === 'lots' ? 2 : recipe?.tricks === 'some' ? 1 : 0,
    rolls: recipe?.tricks === 'lots' ? 4 : recipe?.tricks === 'some' ? 2 : 0,
    tape: !!opts.features?.tape,
  };
  const order =
    opts.kind === 'evolution' || opts.keepOrder
      ? preps.map((p) => p.i)
      : orderSongs(preps, random, style);
  const seq = order.map((i) => preps[i]!);
  const n = seq.length;
  style.budget = (p) => budgetSeconds(n, p, scale);
  const fadeSec = style.journey === 'sleep' ? 8 : 4;
  // Journeys with a tempo curve ride each song toward it (pitch kept, at most 6% so blends fit).
  seq.forEach((p, i) => {
    const want = journeyTempo(style.journey, n > 1 ? i / (n - 1) : 0, style.cadence);
    if (want === null || !p.grid) return;
    const r = want / pulse(p.bpm, want);
    p.base = Math.round(clamp(r, 1 - 0.06, style.journey === 'sleep' ? 1 : 1 + 0.06) * 1e4) / 1e4;
  });

  // Transitions along the order.
  const transitions: Transition[] = [];
  const kinds: TransitionKind[] = [];
  for (let i = 1; i < n; i++) {
    const a = seq[i - 1]!;
    const b = seq[i]!;
    const t = chooseTransition(a, b, keyFit(a, b, style), kinds, random, Math.min(1, scale), style);
    transitions.push(t);
    kinds.push(t.kind);
  }

  // Windows and rates.
  const placed: Placed[] = seq.map((p, i) => {
    const tin = transitions[i - 1];
    const tout = transitions[i];
    const entryKind = tin ? tin.kind : 'start';
    const w = chooseWindow(
      p,
      tin?.barsB ?? 0,
      tout ? tout.barsA : Math.min(scale < 0.7 || style.medley ? 4 : 8, p.nBars),
      entryKind,
      budgetSeconds(n, p, scale),
      style.medley,
      tout?.kind === 'dropswap' ? p.dropAt : null,
    );
    const rIn = tin && tin.barsB > 0 ? tin.rateB : p.base;
    const rOut = tout && tout.barsA > 0 ? tout.rateA : p.base;
    return { p, w, rate: rateCurve(p, w, rIn, rOut, p.base), anchor: 0 };
  });

  // Timeline anchors.
  for (let i = 1; i < n; i++) {
    const A = placed[i - 1]!;
    const B = placed[i]!;
    const t = transitions[i - 1]!;
    const exitStart = barStart(A.p, A.w.out - A.w.exit);
    const end = barStart(A.p, A.w.out);
    if (isCut(t.kind)) B.anchor = timeAt(A, end);
    else if (t.kind === 'fade')
      B.anchor = timeAt(A, end) - Math.min(fadeSec, timeAt(A, end) - timeAt(A, exitStart));
    else B.anchor = timeAt(A, exitStart);
  }

  const clips: Clip[] = [];
  const fx: Fx[] = [];
  const chapters: Chapter[] = [];
  const beatT = (pl: Placed, s: number) => 60 / pl.p.bpm / Math.max(0.5, rateAtSource(pl.rate, s));

  placed.forEach((pl, i) => {
    const { p, w } = pl;
    const tin = transitions[i - 1];
    const tout = transitions[i];
    const sIn = barStart(p, w.in);
    const sEntryEnd = barStart(p, w.in + w.entry);
    const sExit = barStart(p, w.out - w.exit);
    const sOut = barStart(p, w.out);
    const tIn = timeAt(pl, sIn);
    const tEntryEnd = timeAt(pl, sEntryEnd);
    const tExit = timeAt(pl, sExit);
    const tOut = timeAt(pl, sOut);
    const beat = beatT(pl, sExit);

    // The main (full mix) clip, possibly shortened by part-based transitions.
    let mixFrom = sIn;
    let mixTo = sOut;
    if (tin?.kind === 'mashup') mixFrom = sEntryEnd; // its instrumental plays first
    if (tin?.kind === 'acapella') mixFrom = sEntryEnd; // its vocals play first
    if (tout?.kind === 'mashup') mixTo = sExit; // its vocals carry on alone
    if (tout?.kind === 'acapella') mixTo = sExit; // its instrumental carries on
    if (tout?.kind === 'loopout') mixTo = sExit; // its last bar loops from here
    // A stutter roll takes over the last bar.
    const sRoll = tout?.roll ? barStart(p, Math.max(w.in + 1, w.out - 1)) : null;
    if (sRoll !== null) mixTo = sRoll;
    // A brake or spin-back takes over the last beat or two (tape playback).
    const rEnd = rateAtSource(pl.rate, sOut);
    const beatEnd = 60 / (p.bpm * rEnd);
    const tapeT =
      tout?.kind === 'brake'
        ? clamp(2 * beatEnd, 0.6, 1.4)
        : tout?.kind === 'spinback'
          ? clamp(1.5 * beatEnd, 0.5, 1)
          : null;
    const sTape = tapeT !== null ? Math.max(sIn + 0.5, sOut - tapeT * rEnd) : 0;
    if (tapeT !== null) mixTo = sTape;
    const main = emptyClip(
      pl,
      'mix',
      mixFrom,
      Math.min(
        p.song.rhythm.duration,
        mixTo +
          (tout?.kind === 'mashup' || tout?.kind === 'acapella'
            ? beat / 4
            : tout?.kind === 'loopout' || sRoll !== null || tapeT !== null
              ? 0.01
              : 0),
      ),
    );
    const tMainStart = timeAt(pl, mixFrom);
    const tMainEnd = timeAt(pl, mixTo);

    // ----- Entry -----
    if (!tin) {
      main.vol =
        sIn > 1
          ? [
              [r3(tIn), 0],
              [r3(tIn + Math.min(beat, 0.6)), 1],
            ]
          : [[0, 1]];
    } else if (tin.kind === 'blend') {
      const mid = timeAt(pl, barStart(p, w.in + Math.floor(w.entry / 2)));
      main.vol = [
        [r3(tIn), 0],
        [r3(tIn + (tEntryEnd - tIn) * 0.3), 0.85],
        [r3(mid), 1],
      ];
      main.bass = [
        [r3(mid - 0.02), BASS_CUT],
        [r3(mid), 0],
      ];
    } else if (tin.kind === 'filter' || tin.kind === 'loopout') {
      main.vol = [
        [r3(tIn), 0],
        [r3(tIn + (tEntryEnd - tIn) * 0.25), 1],
      ];
      main.lp = [
        [r3(tIn), 350],
        [r3(tEntryEnd), OPEN_LP],
      ];
      main.bass = [
        [r3(tEntryEnd - 0.02), BASS_CUT],
        [r3(tEntryEnd), 0],
      ];
    } else if (isCut(tin.kind)) {
      main.vol = [[r3(tIn), 1]];
      // Medleys slam each hook in.
      if (style.medley && !tin.riser)
        fx.push({ type: 'impact', at: r3(tIn), length: 1.5, gain: 0.4 });
    } else if (tin.kind === 'fade') {
      const t0 = tIn;
      main.vol = [
        [r3(t0), 0],
        [r3(t0 + fadeSec), 1],
      ];
    } else if (tin.kind === 'mashup') {
      // Its instrumental comes in under the previous song's vocals, then the full song takes over.
      const inst = emptyClip(
        pl,
        'instrumental',
        sIn,
        Math.min(p.song.rhythm.duration, sEntryEnd + 0.03),
      );
      inst.vol = [
        [r3(tIn), 0],
        [r3(tIn + beatT(pl, sIn)), 1],
        [r3(tEntryEnd), 1],
        [r3(tEntryEnd + 0.03), 0],
      ];
      inst.hp = [
        [r3(tIn), 300],
        [r3(tIn + (tEntryEnd - tIn) * 0.25), OPEN_HP],
      ];
      clips.push(inst);
      main.vol = [
        [r3(tMainStart), 0],
        [r3(tMainStart + 0.03), 1],
      ];
    } else if (tin.kind === 'acapella') {
      // Its vocals ride over the previous song's beat, then its own music drops in.
      const voc = emptyClip(pl, 'vocals', sIn, Math.min(p.song.rhythm.duration, sEntryEnd + 0.03));
      voc.vol = [
        [r3(tIn), 0],
        [r3(tIn + 0.05), 1],
        [r3(tEntryEnd), 1],
        [r3(tEntryEnd + 0.03), 0],
      ];
      voc.hp = [[r3(tIn), 120]];
      clips.push(voc);
      main.vol = [
        [r3(tMainStart), 0],
        [r3(tMainStart + 0.03), 1],
      ];
      if (tin.riser) fx.push({ type: 'impact', at: r3(tMainStart), length: 1.5, gain: 0.5 });
    }

    // ----- Exit -----
    const vol = main.vol;
    const echoDelay = r3(clamp(0.75 * beat, 0.12, 0.9));
    if (tout && sRoll !== null) {
      // Stutter roll: the last bar's downbeat repeats faster and faster as the filter rises,
      // then the next song drops on the downbeat.
      const tRoll = timeAt(pl, sRoll);
      vol.push([r3(tRoll - 0.004), 1], [r3(tRoll), 0]);
      const span = tOut - tRoll;
      const slots =
        (style.tricks ?? 0) > 1
          ? [0.25, 0.125, 0.125, ...Array<number>(8).fill(0.0625)]
          : [0.25, 0.25, 0.125, 0.125, 0.125, 0.125];
      let at = tRoll;
      slots.forEach((f, k) => {
        const len = f * span;
        const c = emptyClip(pl, 'mix', sRoll, sRoll + len);
        c.rate = [[r3(sRoll), 1]];
        c.at = r3(at);
        c.vol = [
          [r3(at), 0],
          [r3(at + 0.003), 1],
          [r3(at + len - 0.004), 1],
          [r3(at + len), 0],
        ];
        c.hp = [
          [r3(tRoll), OPEN_HP],
          [r3(tOut), 1500],
        ];
        if (k === slots.length - 1) {
          c.echo = [[r3(at), 0.6]];
          c.echoDelay = echoDelay;
        }
        clips.push(c);
        at += len;
      });
    } else if (tout && tapeT !== null) {
      // Brake: the record slows to a stop (pitch falling with it). Spin-back: it's pulled
      // backwards and lets go. Either way the next song drops on the downbeat after.
      const at = tOut - tapeT;
      vol.push([r3(at - 0.004), 1], [r3(at), 0]);
      const c = emptyClip(
        pl,
        'mix',
        sTape,
        Math.min(p.song.rhythm.duration, sTape + rEnd * tapeT + 0.1),
      );
      c.tape = true;
      c.len = r3(tapeT);
      c.at = r3(at);
      c.rate = [[r3(sTape), 1]];
      const r = Math.round(rEnd * 10000) / 10000;
      c.speed =
        tout.kind === 'brake'
          ? [
              [r3(at), r],
              [r3(tOut), 0],
            ]
          : [
              [r3(at), r],
              [r3(at + 0.07), -2.5],
              [r3(tOut), 0],
            ];
      c.vol = [
        [r3(at), 0],
        [r3(at + 0.003), 1],
        [r3(at + tapeT * 0.75), 1],
        [r3(tOut), 0],
      ];
      if (tout.kind === 'spinback') {
        c.echo = [
          [r3(at), 0],
          [r3(tOut), 0.6],
        ];
        c.echoDelay = echoDelay;
      }
      clips.push(c);
    } else if (tout?.kind === 'loopout') {
      // Its last bar before the overlap loops, thinning out under the next song.
      vol.push([r3(tExit - 0.004), 1], [r3(tExit), 0]);
      const bar0 = barStart(p, Math.max(w.in, w.out - w.exit - 1));
      const len = (sExit - bar0) / tout.rateA;
      for (let k = 0; k < w.exit; k++) {
        const at = tExit + k * len;
        const v0 = 1 - 0.6 * (k / w.exit);
        const v1 = 1 - 0.6 * ((k + 1) / w.exit);
        const c = emptyClip(pl, 'mix', bar0, Math.min(p.song.rhythm.duration, sExit + 0.01));
        c.rate = [[r3(bar0), Math.round(tout.rateA * 10000) / 10000]];
        c.at = r3(at);
        c.vol = [
          [r3(at), 0],
          [r3(at + 0.004), v0],
          [r3(at + len - 0.004), k === w.exit - 1 ? 0 : v1],
          [r3(at + len), 0],
        ];
        c.hp = [
          [r3(tExit), OPEN_HP],
          [r3(tOut), 2500],
        ];
        clips.push(c);
      }
    } else if (!tout && style.journey === 'sleep') {
      // Drifting off: the last song slowly darkens and fades over its last 45 s or so.
      const fadeFrom = Math.max(tMainStart + 1, tOut - 45);
      vol.push([r3(fadeFrom), 1], [r3(tOut), 0]);
      main.lp = [...main.lp, [r3(fadeFrom), OPEN_LP], [r3(tOut), 400]];
    } else if (!tout) {
      // Finale: ride out the last phrase and echo away.
      const fadeFrom = timeAt(pl, barStart(p, Math.max(w.in, w.out - 2)));
      vol.push([r3(fadeFrom), 1], [r3(tOut), 0]);
      main.echo = [
        [r3(fadeFrom), 0],
        [r3(tOut), 0.6],
      ];
      main.hp = [...main.hp, [r3(fadeFrom), OPEN_HP], [r3(tOut), 600]];
      main.echoDelay = r3(clamp(0.75 * beat, 0.12, 0.9));
    } else if (tout.kind === 'blend') {
      const mid = timeAt(pl, barStart(p, w.out - w.exit + Math.floor(w.exit / 2)));
      main.bass = [...main.bass, [r3(mid - 0.02), 0], [r3(mid), BASS_CUT]];
      vol.push([r3(mid), 1], [r3(tOut - (tOut - tExit) * 0.2), 0.75], [r3(tOut), 0]);
      main.hp = [...main.hp, [r3(mid), OPEN_HP], [r3(tOut), 500]];
    } else if (tout.kind === 'filter') {
      vol.push([r3(tOut - beat * 4), 1], [r3(tOut), 0]);
      main.hp = [...main.hp, [r3(tExit), OPEN_HP], [r3(tOut), 2500]];
      main.echo = [
        [r3(tOut - beat * 4), 0],
        [r3(tOut), 0.45],
      ];
      main.echoDelay = r3(clamp(0.75 * beat, 0.12, 0.9));
    } else if (tout.kind === 'echo') {
      // Throw the last beats into the echo and cut: the next song drops on the downbeat.
      const throwAt = tOut - beat * 2;
      vol.push([r3(throwAt), 1], [r3(tOut - 0.01), 1], [r3(tOut + 0.03), 0]);
      main.echo = [
        [r3(throwAt), 0],
        [r3(tOut), 0.85],
      ];
      main.hp = [...main.hp, [r3(throwAt), OPEN_HP], [r3(tOut + 2), 1200]];
      main.echoDelay = r3(clamp(0.75 * beat, 0.12, 0.9));
      main.to = r3(Math.min(p.song.rhythm.duration, sOut + 0.05));
    } else if (tout.kind === 'fade') {
      vol.push([r3(tOut - fadeSec), 1], [r3(tOut), 0]);
    } else if (tout.kind === 'mashup') {
      // Music drops away under its own vocals, which carry on over the next song's beat.
      vol.push([r3(tMainEnd - 0.01), 1], [r3(tMainEnd + beat / 4), 0]);
      main.bass = [...main.bass, [r3(tMainEnd - beat * 4), 0], [r3(tMainEnd), BASS_CUT]];
      const voc = emptyClip(
        pl,
        'vocals',
        sExit - beat / 4,
        Math.min(p.song.rhythm.duration, sOut + beat),
      );
      voc.vol = [
        [r3(tExit - beat / 4), 0],
        [r3(tExit), 1],
        [r3(tOut - beat / 2), 1],
        [r3(tOut + beat), 0],
      ];
      voc.hp = [[r3(tExit), 150]];
      voc.echo = [
        [r3(tOut - beat), 0],
        [r3(tOut), 0.6],
      ];
      voc.echoDelay = r3(clamp(0.75 * beat, 0.12, 0.9));
      clips.push(voc);
    } else if (tout.kind === 'acapella') {
      // Its vocals drop out; its beat carries on under the next song's vocals.
      vol.push([r3(tMainEnd - 0.01), 1], [r3(tMainEnd + beat / 4), 0]);
      const inst = emptyClip(
        pl,
        'instrumental',
        sExit - beat / 4,
        Math.min(p.song.rhythm.duration, sOut + beat / 2),
      );
      inst.vol = [
        [r3(tExit - beat / 4), 0],
        [r3(tExit), 1],
        [r3(tOut - beat), 1],
        [r3(tOut + beat / 2), 0],
      ];
      inst.hp = [
        [r3(tOut - beat * 2), OPEN_HP],
        [r3(tOut), 400],
      ];
      clips.push(inst);
    }
    main.vol = sortLane(vol);
    main.hp = sortLane(main.hp);
    main.lp = sortLane(main.lp);
    main.bass = sortLane(main.bass);
    clips.push(main);

    // Riser into the next song's hook.
    if (tout?.riser) {
      const next = placed[i + 1]!;
      const hookAt = timeAt(next, barStart(next.p, next.p.hook.start));
      const len = clamp(4 * 4 * beat, 3, 9);
      fx.push({ type: 'riser', at: r3(hookAt - len), length: r3(len), gain: 0.45 });
      if (tout.kind !== 'acapella')
        fx.push({ type: 'impact', at: r3(hookAt), length: 1.5, gain: 0.5 });
    }

    // A workout shows the pace each song runs at.
    const want = journeyTempo(style.journey, n > 1 ? i / (n - 1) : 0, style.cadence);
    const pace =
      style.journey === 'workout' && want !== null && p.grid
        ? `${Math.round(pulse(p.bpm * p.base, want))} BPM`
        : undefined;
    chapters.push({
      song: p.i,
      trackId: p.song.id,
      title: p.song.title,
      artist: p.song.artist,
      caption: p.song.caption ?? pace,
      at: r3(Math.max(0, tin && tin.barsA > 0 ? (tIn + tEntryEnd) / 2 : tIn)),
      transition: tin?.kind ?? 'start',
    });
  });

  if (style.journey === 'sleep' && n > 1) {
    // Quieter as it goes: about 3.5 dB down by the last song.
    const at = new Map(seq.map((p, k) => [p.i, k / (n - 1)]));
    for (const c of clips) c.gain = r3(c.gain * (1 - 0.33 * (at.get(c.song) ?? 0)));
  }
  // Shift everything so the mix starts at 0.
  const t0 = Math.min(...clips.map((c) => c.at), ...fx.map((f) => f.at));
  if (Math.abs(t0) > 1e-6) {
    const sh = (l: Lane): Lane => l.map(([t, v]) => [r3(t - t0), v]);
    for (const c of clips) {
      c.at = r3(c.at - t0);
      c.vol = sh(c.vol);
      c.hp = sh(c.hp);
      c.lp = sh(c.lp);
      c.bass = sh(c.bass);
      c.echo = sh(c.echo);
      if (c.speed) c.speed = sh(c.speed);
    }
    for (const f of fx) f.at = r3(f.at - t0);
    for (const c of chapters) c.at = r3(Math.max(0, c.at - t0));
  }
  const ends = clips.map(
    (c) =>
      c.at +
      (c.tape ? (c.len ?? 0) : playTime(c.rate, c.from, c.to)) +
      (c.echo.some(([, v]) => v > 0) ? 3 : 0),
  );
  return {
    version: PLAN_VERSION,
    kind: opts.kind,
    seed: opts.seed,
    ...(scale !== 1 ? { scale } : {}),
    ...(recipe && Object.keys(recipe).length ? { recipe } : {}),
    duration: r3(Math.max(...ends, ...fx.map((f) => f.at + f.length))),
    order: seq.map((p) => p.song.id),
    clips: clips.sort((a, b) => a.at - b.at),
    fx: fx.sort((a, b) => a.at - b.at),
    chapters,
  };
}

const sortLane = (l: Lane): Lane => [...l].sort((a, b) => a[0] - b[0]);

function rateAtSource(rate: [number, number][], s: number): number {
  if (!rate.length) return 1;
  if (s <= rate[0]![0]) return rate[0]![1];
  for (let i = 1; i < rate.length; i++) {
    const [x1, y1] = rate[i]!;
    if (s <= x1) {
      const [x0, y0] = rate[i - 1]!;
      return x1 > x0 ? y0 + ((y1 - y0) * (s - x0)) / (x1 - x0) : y1;
    }
  }
  return rate[rate.length - 1]![1];
}

/** The chapter playing at a position of the remix. */
export function chapterAt(chapters: Chapter[], position: number): Chapter | null {
  let cur: Chapter | null = null;
  for (const c of chapters) if (c.at <= position + 0.25) cur = c;
  return cur ?? chapters[0] ?? null;
}
