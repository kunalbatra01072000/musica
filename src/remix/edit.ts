import type { Segment } from './analyze';
import {
  type Chapter,
  type Clip,
  type Fx,
  type Lane,
  type Part,
  PLAN_VERSION,
  type Recipe,
  type RemixPlan,
  type RemixSong,
  rng,
} from './plan';

/**
 * Edits of one song, re-arranged on its own bars (nothing is stretched or shifted): an
 * **extended mix** (DJ intro, breakdown, extra chorus, long outro), a **radio edit** (about
 * 3½ minutes: shorter intro, a verse or two fewer, a tidy fade) and a **loop** that keeps going
 * Infinite Jukebox style, jumping between sections that sound alike so it never just restarts.
 * Cuts land on downbeats with 40 ms crossfades.
 */
export type EditKind = NonNullable<Recipe['edit']>;

export const LOOP_MINUTES = [10, 20, 30] as const;
/** A radio edit aims for about this long (s). */
export const RADIO_SECONDS = 210;
/** Half the crossfade at each cut (s). */
const X = 0.02;

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** A song can be edited when it has a beat grid and a few sections to move around. */
export function canEdit(song: RemixSong): boolean {
  const r = song.rhythm;
  return r.bars.length >= 16 && r.bpm > 40 && r.segments.length >= 3;
}

interface Piece {
  /** Source bars [from, to). */
  from: number;
  to: number;
  part: Part;
  /** Shown in the tracklist where this piece starts. */
  label?: string;
  /** Low-pass / high-pass sweeps over the piece (Hz, start → end). */
  lp?: [number, number];
  hp?: [number, number];
  /** Throw the last beats into the echo and fade away (the end of the edit). */
  outro?: boolean;
  impact?: boolean;
}

function hookOf(segs: Segment[]): number {
  const score = (s: Segment, i: number) =>
    s.end - s.start < 4
      ? -Infinity
      : s.hook + (s.label === 'chorus' ? 0.2 : 0) - (i === 0 ? 0.3 : 0);
  let best = 0;
  segs.forEach((s, i) => {
    if (score(s, i) > score(segs[best]!, best)) best = i;
  });
  return best;
}

/** Sections that sound alike (same kind and length, similar energy): places to jump between. */
export function twins(segs: Segment[], i: number): number[] {
  const s = segs[i]!;
  if (s.label !== 'chorus' && s.label !== 'verse') return [];
  return segs
    .map((t, j) => ({ t, j }))
    .filter(
      ({ t, j }) =>
        j !== i &&
        t.label === s.label &&
        t.end - t.start === s.end - s.start &&
        Math.abs(t.energy - s.energy) < 0.2 &&
        (s.label !== 'chorus' || (t.repeat >= 0.4 && s.repeat >= 0.4)),
    )
    .map(({ j }) => j);
}

function extendedPieces(song: RemixSong, segs: Segment[]): Piece[] {
  const n = song.rhythm.bars.length;
  const h = segs[hookOf(segs)]!;
  const hook8 = { from: h.start, to: Math.min(n, h.start + 8) };
  const lastChorus = [...segs].reverse().find((s) => s.label === 'chorus') ?? h;
  const pieces: Piece[] = [];
  // DJ intro: the hook's beat with the filter opening, or the song's intro sweeping in.
  if (song.stems)
    pieces.push({ ...hook8, part: 'instrumental', label: 'DJ intro', lp: [300, 20000] });
  else {
    const first = segs[0]!;
    pieces.push({
      from: first.start,
      to: Math.min(first.end, first.start + 8),
      part: 'mix',
      label: 'DJ intro',
      hp: [700, 20],
    });
  }
  pieces.push({ from: 0, to: lastChorus.end, part: 'mix', label: 'The song' });
  // Breakdown into one more chorus.
  if (song.stems) pieces.push({ ...hook8, part: 'vocals', label: 'Acapella breakdown' });
  else pieces.push({ ...hook8, part: 'mix', label: 'Breakdown', lp: [380, 20000] });
  pieces.push({ from: h.start, to: h.end, part: 'mix', label: 'Extra chorus', impact: true });
  if (lastChorus.end < n) pieces.push({ from: lastChorus.end, to: n, part: 'mix', label: 'Outro' });
  // Extended outro: the last 8 bars again, filtering and echoing away.
  pieces.push({
    from: Math.max(0, n - 8),
    to: n,
    part: 'mix',
    label: 'Extended outro',
    hp: [20, 900],
    outro: true,
  });
  return pieces;
}

function radioPieces(song: RemixSong, segs: Segment[], target = RADIO_SECONDS): Piece[] {
  const r = song.rhythm;
  const n = r.bars.length;
  const barSec = 240 / r.bpm;
  const len = (s: Segment) => (s.end - s.start) * barSec;
  const keep = segs.map(() => true);
  // A long intro gets to the point: its last 4 bars.
  const introCut =
    segs[0]!.label === 'intro' && segs[0]!.end - segs[0]!.start > 4 ? segs[0]!.end - 4 : 0;
  // A long ending: its first 8 bars, fading.
  const last = segs[segs.length - 1]!;
  const outroEnd = last.label === 'outro' && last.end - last.start > 8 ? last.start + 8 : n;
  let total = (outroEnd - introCut) * barSec;
  const firstChorus = segs.findIndex((s) => s.label === 'chorus');
  // Verses and breaks after the first chorus go first, the least hooky first; never a build
  // right before a chorus, the ending, or the last chorus.
  const lastChorus = segs.map((s) => s.label).lastIndexOf('chorus');
  const cands = segs
    .map((s, i) => ({ s, i }))
    .filter(
      ({ s, i }) =>
        i > Math.max(0, firstChorus) &&
        i < segs.length - 1 &&
        i !== lastChorus &&
        s.label !== 'chorus' &&
        !(s.label === 'build' && segs[i + 1]?.label === 'chorus'),
    )
    .sort((a, b) => a.s.hook - b.s.hook);
  // Then repeated choruses (not the first or the last).
  const choruses = segs
    .map((s, i) => ({ s, i }))
    .filter(({ s, i }) => s.label === 'chorus' && i !== firstChorus && i !== lastChorus);
  for (const { s, i } of [...cands, ...choruses]) {
    if (total <= target) break;
    keep[i] = false;
    total -= len(s);
  }
  const pieces: Piece[] = [];
  for (let i = 0; i < segs.length; i++) {
    if (!keep[i]) continue;
    const s = segs[i]!;
    const from = i === 0 ? introCut : s.start;
    const to = i === segs.length - 1 ? outroEnd : s.end;
    const prev = pieces[pieces.length - 1];
    if (prev && prev.to === from) prev.to = to;
    else pieces.push({ from, to, part: 'mix', label: pieces.length ? 'Edit' : 'Radio edit' });
  }
  const end = pieces[pieces.length - 1]!;
  if (outroEnd < n) end.outro = true;
  return pieces;
}

function loopPieces(
  song: RemixSong,
  segs: Segment[],
  minutes: number,
  random: () => number,
): Piece[] {
  const barSec = 240 / song.rhythm.bpm;
  const target = minutes * 60;
  const lastIdx = segs.length - 1;
  const firstBody = segs[0]!.label === 'intro' && segs.length > 2 ? 1 : 0;
  const order: number[] = [];
  let total = 0;
  let i = 0;
  let sinceJump = 0;
  for (let guard = 0; guard < 5000; guard++) {
    order.push(i);
    total += (segs[i]!.end - segs[i]!.start) * barSec;
    sinceJump++;
    if (total >= target) break;
    let next = i + 1;
    const alike = twins(segs, i).filter((j) => j + 1 <= lastIdx - 1);
    // Jump to what follows a section that sounds like this one, now and then.
    if (alike.length && sinceJump >= 2 && random() < 0.35) {
      next = alike[Math.floor(random() * alike.length)]! + 1;
      sinceJump = 0;
    }
    // Never reach the ending while it's meant to keep going: back to the top of the song.
    if (next >= lastIdx) {
      next = firstBody;
      sinceJump = 0;
    }
    i = next;
  }
  // Then play out to the end of the song.
  for (let k = order[order.length - 1]! + 1; k <= lastIdx; k++) order.push(k);
  const pieces: Piece[] = [];
  for (const k of order) {
    const s = segs[k]!;
    const prev = pieces[pieces.length - 1];
    if (prev && prev.to === s.start) prev.to = s.end;
    else
      pieces.push({
        from: s.start,
        to: s.end,
        part: 'mix',
        label: pieces.length ? `Loop · ${s.label}` : 'Loop',
      });
  }
  pieces[pieces.length - 1]!.outro = true;
  return pieces;
}

export function planEdit(
  song: RemixSong,
  opts: { seed: number; edit: EditKind; minutes?: number },
): RemixPlan {
  if (!canEdit(song)) throw new Error('This song has no steady beat to edit on');
  const r = song.rhythm;
  const n = r.bars.length;
  const segs = r.segments.filter((s) => s.end > s.start).sort((a, b) => a.start - b.start);
  const random = rng(opts.seed);
  const minutes = clamp(opts.minutes ?? 10, 2, 60);
  const pieces =
    opts.edit === 'extended'
      ? extendedPieces(song, segs)
      : opts.edit === 'radio'
        ? radioPieces(song, segs)
        : loopPieces(song, segs, minutes, random);

  const barLen = 240 / r.bpm;
  const beat = barLen / 4;
  const barAt = (k: number) =>
    k <= 0
      ? r.bars[0]!
      : k < n
        ? r.bars[k]!
        : Math.min(r.duration, r.bars[n - 1]! + (k - n + 1) * barLen);
  const pathOf = (p: Part) =>
    p === 'mix' ? song.path : p === 'vocals' ? song.stems!.vocals : song.stems!.instrumental;
  const clips: Clip[] = [];
  const fx: Fx[] = [];
  const chapters: Chapter[] = [];
  let t = 0;
  pieces.forEach((p, k) => {
    const first = k === 0;
    const last = k === pieces.length - 1;
    // The song's own opening and ending keep their lead-in and tail.
    const s0 = p.part === 'mix' && p.from === 0 && first ? 0 : barAt(p.from);
    const s1 = p.to >= n && last && !p.outro ? r.duration : barAt(p.to);
    if (s1 - s0 < 0.2) return;
    const len = s1 - s0;
    const from = Math.max(0, s0 - X);
    const to = Math.min(r.duration, s1 + (p.outro ? beat : X));
    const at = t - (s0 - from);
    const tEnd = t + len;
    const vol: Lane =
      s0 === 0
        ? [[0, 1]]
        : [
            [r3(t - X), 0],
            [r3(t + X), 1],
          ];
    const clip: Clip = {
      song: 0,
      part: p.part,
      path: pathOf(p.part),
      from: r3(from),
      to: r3(to),
      at: r3(at),
      rate: [[r3(from), 1]],
      gain: p.part === 'vocals' ? 1.1 : 1,
      vol,
      hp: p.hp
        ? [
            [r3(t), p.hp[0]],
            [r3(tEnd), p.hp[1]],
          ]
        : [],
      lp: p.lp
        ? [
            [r3(t), p.lp[0]],
            [r3(tEnd), p.lp[1]],
          ]
        : [],
      bass: [],
      echo: [],
      echoDelay: r3(clamp(0.75 * beat, 0.12, 0.9)),
    };
    if (p.outro) {
      const fadeFrom = Math.max(t, tEnd - 4 * barLen);
      vol.push([r3(fadeFrom), 1], [r3(tEnd), 0]);
      clip.echo = [
        [r3(fadeFrom), 0],
        [r3(tEnd), 0.6],
      ];
    } else if (!last) vol.push([r3(tEnd - X), 1], [r3(tEnd + X), 0]);
    if (p.part === 'vocals') {
      clip.hp = [[r3(t), 120]];
      clip.echo = [
        [r3(tEnd - 2 * beat), 0],
        [r3(tEnd), 0.5],
      ];
    }
    clips.push(clip);
    if (p.impact) fx.push({ type: 'impact', at: r3(t), length: 1.5, gain: 0.45 });
    if (p.label)
      chapters.push({
        song: 0,
        trackId: song.id,
        title: song.title,
        artist: song.artist,
        caption: p.label,
        at: r3(Math.max(0, t)),
        transition: first ? 'start' : 'cut',
      });
    t = tEnd;
  });
  const t0 = Math.min(0, ...clips.map((c) => c.at));
  if (t0 < 0) {
    const sh = (l: Lane): Lane => l.map(([x, v]) => [r3(x - t0), v]);
    for (const c of clips) {
      c.at = r3(c.at - t0);
      c.vol = sh(c.vol);
      c.hp = sh(c.hp);
      c.lp = sh(c.lp);
      c.echo = sh(c.echo);
    }
    for (const f of fx) f.at = r3(f.at - t0);
    for (const c of chapters) c.at = r3(c.at - t0);
  }
  const tail = clips.some((c) => c.echo.some(([, v]) => v > 0)) ? 3 : 0;
  const recipe: Recipe = {
    mode: 'edit',
    edit: opts.edit,
    ...(opts.edit === 'loop' ? { minutes } : {}),
  };
  return {
    version: PLAN_VERSION,
    kind: 'mix',
    seed: opts.seed,
    recipe,
    duration: r3(t - t0 + tail),
    order: [song.id],
    clips,
    fx,
    chapters,
  };
}

/** "Extended Mix", "Radio Edit", "30-min Loop". */
export function editName(edit: EditKind, minutes?: number): string {
  return edit === 'extended'
    ? 'Extended Mix'
    : edit === 'radio'
      ? 'Radio Edit'
      : `${minutes ?? 10}-min Loop`;
}
