import {
  beatMatchable,
  type Chapter,
  type Clip,
  keyDistance,
  type Lane,
  MAX_STRETCH,
  PLAN_VERSION,
  type RemixPlan,
  type RemixSong,
  tempoMatch,
} from './plan';

/**
 * A vs B: one song's separated vocals sung over another song's instrumental for a whole song,
 * choruses over choruses (AutoMashUpper's "mashability": keys that fit without shifting, tempos
 * within the stretch limit, steady beat grids). The vocals are placed in 8-bar chunks, each
 * pinned to the beat's bars, so they never drift; keys are never shifted.
 */

export interface Mashability {
  ok: boolean;
  /** 0..1 (only meaningful when ok). */
  score: number;
  /** "Same key · 3% tempo change" / why it doesn't fit. */
  why: string;
}

const pct = (x: number) => `${Math.round(Math.abs(x - 1) * 100)}%`;

/** Rates that put `voc`'s beat on `beat`'s: [vocals rate, beat rate, beat ratio k]. */
function rates(
  voc: RemixSong,
  beat: RemixSong,
): { rv: number; rb: number; k: number; gap: number } {
  // k: one vocal-song beat = k beats of the beat song.
  const { k, gap } = tempoMatch(beat.rhythm.bpm, voc.rhythm.bpm);
  const mid = Math.sqrt(beat.rhythm.bpm * voc.rhythm.bpm * k);
  return { rb: mid / beat.rhythm.bpm, rv: mid / (voc.rhythm.bpm * k), k, gap };
}

/** How well `voc`'s vocals sit on `beat`'s instrumental. */
export function mashability(voc: RemixSong, beat: RemixSong): Mashability {
  const no = (why: string): Mashability => ({ ok: false, score: 0, why });
  if (!voc.stems || !beat.stems) return no('Needs both songs prepared for karaoke');
  const a = voc.rhythm;
  const b = beat.rhythm;
  if (a.bars.length < 16 || b.bars.length < 16 || a.bpm <= 40 || b.bpm <= 40)
    return no('No steady beat to lock to');
  const { rv, rb, gap } = rates(voc, beat);
  if (
    !beatMatchable(gap) ||
    Math.abs(rv - 1) > MAX_STRETCH + 1e-9 ||
    Math.abs(rb - 1) > MAX_STRETCH + 1e-9
  )
    return no(`Tempos too far apart (${Math.round(a.bpm)} and ${Math.round(b.bpm)} BPM)`);
  const sure = a.keyConfidence >= 0.15 && b.keyConfidence >= 0.15;
  const keys = sure ? keyDistance(a.key, a.minor, b.key, b.minor) : 1;
  if (keys > 1) return no('Keys clash (musica never changes a song’s key)');
  const steady = a.steady && b.steady;
  const score = Math.max(
    0.05,
    1 -
      0.45 * (gap / Math.log(1 + 2 * MAX_STRETCH)) -
      0.2 * keys -
      (steady ? 0 : 0.2) -
      (sure ? 0 : 0.1),
  );
  const keyText = !sure ? 'Key unsure' : keys === 0 ? 'Same key' : 'Neighbouring keys';
  const tempoText =
    Math.abs(rv - 1) < 0.005 && Math.abs(rb - 1) < 0.005
      ? 'same tempo'
      : `tempos meet (${pct(rv)} and ${pct(rb)})`;
  return {
    ok: true,
    score: Math.round(score * 100) / 100,
    why: `${keyText} · ${tempoText}${steady ? '' : ' · a live beat may wander a little'}`,
  };
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const X = 0.01;

/** Time of bar `i` (fractions in between; past the last bar at the song's tempo). */
function barAt(r: RemixSong['rhythm'], i: number): number {
  const n = r.bars.length;
  const len = 240 / r.bpm;
  const k = Math.floor(i);
  const at = (j: number) => (j < n ? r.bars[j]! : r.bars[n - 1]! + (j - n + 1) * len);
  return Math.min(r.duration, at(k) + (i - k) * (at(k + 1) - at(k)));
}

function hookBar(s: RemixSong): number {
  const segs = s.rhythm.segments.filter((g) => g.end - g.start >= 4);
  let best = segs[0];
  for (const g of segs)
    if (
      !best ||
      g.hook + (g.label === 'chorus' ? 0.2 : 0) > best.hook + (best.label === 'chorus' ? 0.2 : 0)
    )
      best = g;
  return best?.start ?? Math.floor(s.rhythm.bars.length / 3);
}

/** The plan: `voc`'s vocals over `beat`'s instrumental, hooks lined up. */
export function planVersus(voc: RemixSong, beat: RemixSong, seed = 1): RemixPlan {
  const m = mashability(voc, beat);
  if (!m.ok) throw new Error(m.why);
  const a = voc.rhythm;
  const b = beat.rhythm;
  const { rb, k } = rates(voc, beat);
  const nA = a.bars.length;
  const nB = b.bars.length;
  const barA = (i: number) => barAt(a, i);
  const barB = (i: number) => barAt(b, i);
  // B bar of A bar i: hooks on the same downbeat (k B beats per A beat).
  const offset = hookBar(beat) - hookBar(voc) * k;
  const toB = (i: number) => offset + i * k;
  // Chunks of 8 beat-song bars, as many vocal bars as that spans.
  const stepB = 8;
  const stepA = stepB / k;
  let i0 = Math.max(0, Math.ceil(-offset / k));
  while (toB(i0) % 1 !== 0) i0++;
  const lastA = Math.min(nA, Math.floor((nB - offset) / k));
  if (lastA - i0 < stepA) throw new Error('These songs barely overlap');
  // The beat starts up to 8 bars before the singing.
  const startB = Math.max(0, toB(i0) - 8);
  const endB = Math.min(nB, toB(lastA));
  const sB0 = startB === 0 ? 0 : barB(startB);
  const tB = (bar: number) => (barB(bar) - sB0) / rb;
  const clips: Clip[] = [];
  const echoDelay = r3(Math.min(0.9, Math.max(0.12, (0.75 * 60) / (b.bpm * rb))));
  const tEnd = tB(endB);
  const fadeFrom = tB(Math.max(startB, endB - 4));
  const inst: Clip = {
    song: 1,
    part: 'instrumental',
    path: beat.stems!.instrumental,
    from: r3(sB0),
    to: r3(Math.min(b.duration, barB(endB) + 0.05)),
    at: 0,
    rate: [[r3(sB0), Math.round(rb * 10000) / 10000]],
    gain: 1,
    vol: [
      [0, startB === 0 ? 1 : 0],
      [0.05, 1],
      [r3(fadeFrom), 1],
      [r3(tEnd), 0],
    ],
    hp: [
      [r3(fadeFrom), 20],
      [r3(tEnd), 700],
    ],
    lp: [],
    bass: [],
    echo: [],
    echoDelay,
  };
  clips.push(inst);
  for (let i = i0; i < lastA; i += stepA) {
    const j = Math.min(lastA, i + stepA);
    const s0 = barA(i);
    const s1 = barA(j);
    const t0 = tB(toB(i));
    const t1 = tB(toB(j));
    // Exactly as fast as this stretch of the beat needs: the next chunk starts on its bar again.
    const rate = Math.round(((s1 - s0) / (t1 - t0)) * 10000) / 10000;
    const last = j >= lastA;
    const vol: Lane = [
      [r3(t0 - X), 0],
      [r3(t0 + X), 1],
    ];
    if (last) vol.push([r3(Math.max(t0 + X, fadeFrom)), 1], [r3(tEnd), 0]);
    else vol.push([r3(t1 - X), 1], [r3(t1 + X), 0]);
    clips.push({
      song: 0,
      part: 'vocals',
      path: voc.stems!.vocals,
      from: r3(Math.max(0, s0 - X * rate)),
      to: r3(Math.min(a.duration, s1 + X * rate)),
      at: r3(t0 - X),
      rate: [[r3(Math.max(0, s0 - X * rate)), rate]],
      gain: 1.05,
      vol,
      hp: [[r3(t0), 110]],
      lp: [],
      bass: [],
      echo: last
        ? [
            [r3(fadeFrom), 0],
            [r3(tEnd), 0.55],
          ]
        : [],
      echoDelay,
    });
  }
  const chapters: Chapter[] = [
    {
      song: 1,
      trackId: beat.id,
      title: beat.title,
      artist: beat.artist,
      caption: 'The beat',
      at: 0,
      transition: 'start',
    },
    {
      song: 0,
      trackId: voc.id,
      title: voc.title,
      artist: voc.artist,
      caption: 'The vocals',
      at: r3(Math.max(0, tB(toB(i0)))),
      transition: 'mashup',
    },
  ];
  // Clips may start a hair before 0 (the first crossfade).
  const t0 = Math.min(0, ...clips.map((c) => c.at));
  if (t0 < 0) {
    const sh = (l: Lane): Lane => l.map(([x, v]) => [r3(x - t0), v]);
    for (const c of clips) {
      c.at = r3(c.at - t0);
      c.vol = sh(c.vol);
      c.hp = sh(c.hp);
      c.echo = sh(c.echo);
    }
    for (const c of chapters) if (c.at > 0) c.at = r3(c.at - t0);
  }
  return {
    version: PLAN_VERSION,
    kind: 'mix',
    seed,
    recipe: { mode: 'versus' },
    duration: r3(tEnd - t0 + 3),
    order: [voc.id, beat.id],
    clips: clips.sort((x, y) => x.at - y.at),
    fx: [],
    chapters,
  };
}
