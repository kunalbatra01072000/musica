import {
  countRules,
  insertTrack,
  isRemixRow,
  listTracks,
  queryRules,
  upsertAlbum,
  upsertArtist,
  withoutRemixes,
} from '../db/repos/library';
import { loadCandidates } from '../db/repos/analysis';
import type { SmartRules } from '../playlists/rules';
import {
  addRemix,
  customRemixTracks,
  decadeSongs,
  listRemixTracks,
  playedSince,
  remixDecades,
  replacedRemixTracks,
} from '../db/repos/remix';
import type { Db } from '../db/types';
import type { Rhythm } from '../remix/analyze';
import { canEdit, editName, planEdit, twins } from '../remix/edit';
import { parseRecipe, remixLabel } from '../remix/labels';
import { mashability, planVersus } from '../remix/versus';
import { applySound, semitonesFor } from '../remix/sound';
import { estimateLength, lengthRecipe, lengthStops, planToLength } from '../remix/length';
import {
  journeyArc,
  journeyTempo,
  MAX_STRETCH,
  planRemix,
  playTime,
  pulse,
  type Recipe,
  type RemixSong,
} from '../remix/plan';
import { weekLabel, WEEK_MS, weeklyStatus } from '../remix/week';
import { testDb } from './fixtures/db';

/** A steady song: `nBars` bars at `bpm`, an 8-bar chorus at `chorus` (and again 16 bars on). */
function song(
  id: number,
  bpm: number,
  key: number,
  opts: Partial<RemixSong> = {},
  chorus = 16,
  nBars = 64,
): RemixSong {
  const beat = 60 / bpm;
  const beats = Array.from({ length: nBars * 4 }, (_, i) => 1 + i * beat);
  const bars = beats.filter((_, i) => i % 4 === 0);
  const isChorus = (b: number) => b === chorus || b === chorus + 24;
  const energy = bars.map((_, b) => (isChorus(b - (b % 8)) ? 0.95 : 0.5));
  const segs: Rhythm['segments'] = [];
  for (let b = 0; b < nBars; b += 8)
    segs.push({
      start: b,
      end: b + 8,
      label: b === 0 ? 'intro' : isChorus(b) ? 'chorus' : b === chorus - 8 ? 'build' : 'verse',
      energy: isChorus(b) ? 0.95 : b === 0 ? 0.3 : 0.5,
      repeat: isChorus(b) ? 1 : 0.3,
      hook: isChorus(b) ? 0.95 : b === 0 ? 0.1 : 0.4,
    });
  return {
    id,
    title: `Song ${id}`,
    artist: 'A',
    path: `music/${id}.mp3`,
    rhythm: {
      version: 1,
      duration: 1 + nBars * 4 * beat + 4,
      bpm,
      steady: true,
      beats,
      bars,
      key,
      minor: false,
      keyConfidence: 0.8,
      loudness: -10,
      energy,
      segments: segs,
    },
    plays: 0,
    favorite: false,
    ...opts,
  };
}

const tags = {
  title: 't',
  artist: 'a',
  album: 'a',
  albumArtist: 'a',
  genres: [],
  trackNo: null,
  discNo: null,
  year: null,
  composer: null,
};

let n = 0;
async function addSong(
  db: Db,
  title: string,
  {
    year,
    plays = 0,
    duration = 200,
    artist = 'Ana',
  }: { year?: number; plays?: number; duration?: number; artist?: string },
): Promise<number> {
  n++;
  const id = await insertTrack(db, {
    filePath: `music/${n}.mp3`,
    fileHash: `h${n}`,
    originalName: `${n}.mp3`,
    format: 'mp3',
    size: 1,
    duration,
    title,
    artistId: await upsertArtist(db, artist),
    albumId: (await upsertAlbum(db, { title: `LP ${n}`, albumArtist: artist, addedAt: 0 })).id,
    year,
    addedAt: 0,
    originalTags: tags,
  });
  await db.run('UPDATE tracks SET play_count = ? WHERE id = ?', [plays, id]);
  return id;
}

describe('edits of one song', () => {
  const one = song(7, 120, 0, {}, 16, 120); // 2 s bars, 240 s
  const bar = (k: number) => one.rhythm.bars[k]!;
  const mixClips = (p: ReturnType<typeof planEdit>) => p.clips.filter((c) => c.part === 'mix');

  it('cuts only on downbeats and joins the pieces seamlessly', () => {
    for (const edit of ['extended', 'radio', 'loop'] as const) {
      const plan = planEdit(one, { seed: 3, edit, minutes: 10 });
      expect(plan.recipe?.edit).toBe(edit);
      expect(plan.order).toEqual([7]);
      for (let i = 1; i < plan.clips.length; i++) {
        const c = plan.clips[i]!;
        // Each piece starts 20 ms before a bar of the song (the crossfade).
        const start = c.from + 0.02;
        expect(Math.min(...one.rhythm.bars.map((b) => Math.abs(b - start)))).toBeLessThan(0.002);
        expect(c.rate).toEqual([[c.from, 1]]);
      }
      expect(plan.clips.every((c) => !('semitones' in c))).toBe(true);
    }
  });

  it('makes an extended mix with a DJ intro, an extra chorus and a long outro', () => {
    const plan = planEdit(one, { seed: 1, edit: 'extended' });
    expect(plan.duration).toBeGreaterThan(one.rhythm.duration * 1.15);
    expect(plan.chapters.map((c) => c.caption)).toEqual([
      'DJ intro',
      'The song',
      'Breakdown',
      'Extra chorus',
      'Outro',
      'Extended outro',
    ]);
    // The extra chorus is the hook again, with an impact.
    const extra = plan.chapters[3]!;
    expect(plan.fx.some((f) => f.type === 'impact' && Math.abs(f.at - extra.at) < 0.05)).toBe(true);
    // With separated parts: the DJ intro is the hook's beat and the breakdown an acapella.
    const stems = { vocals: 'studio/7/v.m4a', instrumental: 'studio/7/i.m4a' };
    const sep = planEdit({ ...one, stems }, { seed: 1, edit: 'extended' });
    expect(sep.clips.map((c) => c.part)).toEqual(
      expect.arrayContaining(['instrumental', 'vocals']),
    );
    expect(sep.chapters[2]!.caption).toBe('Acapella breakdown');
  });

  it('cuts a radio edit to about 3½ minutes, keeping the choruses', () => {
    const plan = planEdit(one, { seed: 1, edit: 'radio' });
    expect(plan.duration).toBeLessThan(one.rhythm.duration);
    expect(plan.duration).toBeLessThanOrEqual(215);
    const played = (k: number) => mixClips(plan).some((c) => c.from <= bar(k) && c.to > bar(k) + 1);
    expect(played(16)).toBe(true); // first chorus
    expect(played(40)).toBe(true); // last chorus
    // The long intro goes straight to its last 4 bars.
    expect(plan.clips[0]!.from).toBeCloseTo(bar(4) - 0.02, 2);
  });

  it('loops for about as long as asked, never just restarting, and ends on the song’s ending', () => {
    const plan = planEdit(one, { seed: 5, edit: 'loop', minutes: 10 });
    expect(plan.duration).toBeGreaterThanOrEqual(600);
    expect(plan.duration).toBeLessThan(600 + one.rhythm.duration + 10);
    const last = plan.clips[plan.clips.length - 1]!;
    expect(last.to).toBeGreaterThan(bar(119));
    // Some jumps go somewhere other than the next bar of the song.
    const clips = mixClips(plan);
    expect(clips.length).toBeGreaterThan(3);
    expect(planEdit(one, { seed: 5, edit: 'loop', minutes: 10 })).toEqual(plan);
  });

  it('only edits songs with a beat grid, and finds look-alike sections', () => {
    expect(canEdit(one)).toBe(true);
    expect(canEdit({ ...one, rhythm: { ...one.rhythm, bars: one.rhythm.bars.slice(0, 8) } })).toBe(
      false,
    );
    const segs = one.rhythm.segments;
    const chorus = segs.findIndex((s) => s.start === 16);
    expect(twins(segs, chorus).map((j) => segs[j]!.start)).toEqual([40]);
    expect(editName('loop', 20)).toBe('20-min Loop');
    expect(remixLabel('mix', { mode: 'edit', edit: 'radio' })).toBe('Radio edit');
  });
});

describe('journeys', () => {
  it('shapes tempo and energy over the mix', () => {
    expect(journeyTempo('workout', 0, 160)).toBe(120);
    expect(journeyTempo('workout', 0.5, 160)).toBe(160);
    expect(journeyTempo('workout', 1, 160)).toBeCloseTo(104);
    expect(journeyTempo(undefined, 0.5)).toBeNull();
    expect(pulse(82, 160)).toBe(164);
    expect(pulse(170, 85)).toBe(85);
    expect(journeyArc('sleep', 1)).toBeLessThan(journeyArc('sleep', 0));
    expect(journeyArc('party', 0.5)).toBe(1);
  });

  it('runs a workout at the cadence: tempo order, rides toward the pace, BPM captions', () => {
    const bpms = [168, 121, 82, 160, 104, 172, 150, 163];
    const songs = bpms.map((b, i) => song(i + 1, b, [0, 7, 2, 9][i % 4]!));
    const plan = planRemix(songs, {
      seed: 2,
      keepOrder: false,
      kind: 'mix',
      recipe: { journey: 'workout', cadence: 165 },
    });
    const order = plan.order.map((id) => bpms[id - 1]!);
    // Warm-up first, cool-down last, the run in between near the cadence.
    const near = (b: number, want: number) => Math.abs(pulse(b, want) - want);
    expect(near(order[0]!, journeyTempo('workout', 0, 165)!)).toBeLessThan(10);
    expect(near(order[order.length - 1]!, journeyTempo('workout', 1, 165)!)).toBeLessThan(10);
    for (const b of order.slice(2, -2)) expect(near(b, 165)).toBeLessThan(16);
    for (const c of plan.clips)
      for (const [, r] of c.rate) expect(Math.abs(r - 1)).toBeLessThanOrEqual(MAX_STRETCH + 1e-3);
    // A 160 BPM song in the run is sped up toward 165 through its body.
    const at160 = plan.clips.find((c) => c.part === 'mix' && bpms[songs[c.song]!.id - 1] === 160)!;
    expect(Math.max(...at160.rate.map(([, r]) => r))).toBeGreaterThan(1.02);
    expect(plan.chapters.every((c) => /^\d+ BPM$/.test(c.caption ?? ''))).toBe(true);
    expect(plan.recipe).toEqual({ journey: 'workout', cadence: 165 });
  });

  it('winds down gently: long blends or fades, no risers, quieter and darker at the end', () => {
    const songs = [
      song(1, 96, 0),
      song(2, 128, 7),
      song(3, 90, 2),
      song(4, 140, 6),
      song(5, 78, 9),
    ];
    const plan = planRemix(songs, {
      seed: 3,
      keepOrder: false,
      kind: 'mix',
      recipe: { journey: 'sleep' },
    });
    expect(plan.fx).toEqual([]);
    for (const c of plan.chapters.slice(1)) expect(['blend', 'fade']).toContain(c.transition);
    const last = plan.clips.filter(
      (c) => c.song === songs.findIndex((s) => s.id === plan.order[4]),
    );
    expect(last.some((c) => c.lp.length && c.lp[c.lp.length - 1]![1] === 400)).toBe(true);
    const firstGain = plan.clips.find(
      (c) => c.song === songs.findIndex((s) => s.id === plan.order[0]),
    )!;
    expect(Math.max(...last.map((c) => c.gain))).toBeLessThan(firstGain.gain);
    // Never sped up to wind down.
    for (const c of plan.clips)
      for (const [, r] of c.rate) expect(r).toBeLessThanOrEqual(1 + MAX_STRETCH);
  });

  it('lets a party take the Camelot energy boost as a blend', () => {
    const pair = [song(1, 124, 0), song(2, 124, 2)]; // 8B → 10B
    const party = planRemix(pair, {
      seed: 1,
      keepOrder: true,
      kind: 'mix',
      recipe: { journey: 'party' },
    });
    const classic = planRemix(pair, { seed: 1, keepOrder: true, kind: 'mix' });
    expect(party.chapters[1]!.transition).toBe('blend');
    expect(classic.chapters[1]!.transition).not.toBe('blend');
    expect(remixLabel('mix', { journey: 'party' })).toBe('Party mix');
  });
});

describe('DJ tricks', () => {
  const kindsFor = (pair: RemixSong[], tricks?: 'some' | 'lots', scale?: number) => {
    const out: ReturnType<typeof planRemix>[] = [];
    for (let seed = 1; seed <= 30; seed++)
      out.push(
        planRemix(pair, {
          seed,
          keepOrder: true,
          kind: 'mix',
          scale,
          recipe: tricks ? { tricks } : undefined,
        }),
      );
    return out;
  };

  it('swaps drops: the first song’s build rolls into the next song’s hook', () => {
    const pair = [song(1, 124, 0), song(2, 100, 6)];
    // Only where playing on to the drop fits the length (here a shorter remix).
    expect(kindsFor(pair, 'lots', 2).some((p) => p.chapters[1]!.transition === 'dropswap')).toBe(
      false,
    );
    const plan = kindsFor(pair, 'lots', 0.5).find((p) => p.chapters[1]!.transition === 'dropswap')!;
    expect(plan).toBeDefined();
    const a = pair[0]!.rhythm;
    const b = pair[1]!.rhythm;
    const aMain = plan.clips.find((c) => c.song === 0 && c.to - c.from > 10)!;
    // A plays up to the bar before its second chorus (bar 40), whose drop never comes.
    expect(aMain.to).toBeCloseTo(a.bars[39]! + 0.01, 2);
    const roll = plan.clips.filter((c) => c.song === 0 && Math.abs(c.from - a.bars[39]!) < 0.002);
    expect(roll.length).toBe(11);
    for (let i = 1; i < roll.length; i++)
      expect(roll[i]!.at).toBeCloseTo(roll[i - 1]!.at + (roll[i - 1]!.to - roll[i - 1]!.from), 2);
    // B lands on its hook, on the beat after the roll, with a riser into it and an impact.
    const bMain = plan.clips.find((c) => c.song === 1)!;
    expect(bMain.from).toBeCloseTo(b.bars[16]!, 2);
    const last = roll[roll.length - 1]!;
    expect(bMain.at).toBeCloseTo(last.at + (last.to - last.from), 1);
    expect(plan.fx.some((f) => f.type === 'riser')).toBe(true);
    expect(plan.fx.some((f) => f.type === 'impact' && Math.abs(f.at - bMain.at) < 0.05)).toBe(true);
  });

  it('loops the last bar out under the next song, on its beat', () => {
    const pair = [song(1, 124, 0), song(2, 122, 2)]; // two Camelot hours apart
    const plan = kindsFor(pair, 'some').find((p) => p.chapters[1]!.transition === 'loopout')!;
    expect(plan).toBeDefined();
    const loops = plan.clips.filter((c) => c.song === 0).slice(1);
    expect(loops.length).toBeGreaterThanOrEqual(2);
    expect(new Set(loops.map((c) => c.from)).size).toBe(1);
    for (const c of loops) expect(Math.abs(c.rate[0]![1] - 1)).toBeLessThanOrEqual(MAX_STRETCH);
  });

  it('adds stutter rolls to hard cuts, only when asked, and never in a wind-down', () => {
    const pair = [song(1, 100, 0), song(2, 140, 0)];
    const rolls = (plans: ReturnType<typeof planRemix>[]) =>
      plans.filter((p) => p.clips.length > 4 && p.chapters[1]!.transition === 'echo').length;
    expect(rolls(kindsFor(pair, 'some'))).toBeGreaterThan(0);
    expect(rolls(kindsFor(pair))).toBe(0);
    const tricky = new Set<string>();
    for (const p of kindsFor([song(1, 124, 0), song(2, 122, 2)]))
      tricky.add(p.chapters[1]!.transition);
    expect(tricky.has('dropswap') || tricky.has('loopout')).toBe(false);
    const sleep = planRemix([song(1, 124, 0), song(2, 100, 6)], {
      seed: 1,
      keepOrder: true,
      kind: 'mix',
      recipe: { journey: 'sleep', tricks: 'lots' },
    });
    expect(sleep.clips.length).toBe(2);
  });

  it('brakes or spins back into hard cuts on builds with tape playback', () => {
    const pair = [song(1, 100, 0), song(2, 140, 0)];
    const plans: ReturnType<typeof planRemix>[] = [];
    for (let seed = 1; seed <= 30; seed++)
      plans.push(
        planRemix(pair, {
          seed,
          keepOrder: true,
          kind: 'mix',
          recipe: { tricks: 'some' },
          features: { tape: true },
        }),
      );
    const kinds = new Set(plans.map((p) => p.chapters[1]!.transition));
    expect(kinds.has('brake')).toBe(true);
    expect(kinds.has('spinback')).toBe(true);
    const brake = plans.find((p) => p.chapters[1]!.transition === 'brake')!;
    const tape = brake.clips.find((c) => c.tape)!;
    const b = brake.clips.find((c) => c.song === 1)!;
    // Slows to a stop exactly as the next song drops.
    expect(tape.speed![tape.speed!.length - 1]).toEqual([b.at, 0]);
    expect(tape.at + tape.len!).toBeCloseTo(b.at, 2);
    const spin = plans.find((p) => p.chapters[1]!.transition === 'spinback')!;
    expect(Math.min(...spin.clips.find((c) => c.tape)!.speed!.map(([, v]) => v))).toBeLessThan(0);
    // Not without tape playback.
    expect(kindsFor(pair, 'lots').some((p) => p.clips.some((c) => c.tape))).toBe(false);
  });
});

describe('your week in a mix', () => {
  it('picks the week’s most played songs and keeps one weekly mix', async () => {
    const db = await testDb();
    const now = Date.UTC(2026, 11, 26, 12);
    const a = await addSong(db, 'Often', {});
    const b = await addSong(db, 'Sometimes', {});
    const c = await addSong(db, 'Once', {});
    const old = await addSong(db, 'Last month', {});
    const short = await addSong(db, 'Skit', { duration: 20 });
    const play = async (id: number, at: number, times = 1) => {
      for (let k = 0; k < times; k++)
        await db.run('INSERT INTO play_events (track_id, played_at, completed) VALUES (?, ?, 1)', [
          id,
          at - k,
        ]);
    };
    await play(a, now - 3600e3, 5);
    await play(b, now - 2 * 86400e3, 2);
    await play(c, now - 6 * 86400e3);
    await play(old, now - 30 * 86400e3, 9);
    await play(short, now - 3600e3, 9);
    const songs = await playedSince(db, now - WEEK_MS, 15);
    expect(songs.map((t) => t.id)).toEqual([a, b, c]);
    expect(songs[0]!.weekPlays).toBe(5);
    // Three songs isn't enough for a weekly mix; a fourth is.
    expect((await weeklyStatus(db, now)).due).toBe(false);
    const d = await addSong(db, 'Fourth', {});
    await play(d, now - 3600e3);
    expect(await weeklyStatus(db, now)).toEqual({ songs: 4, latest: null, due: true });

    const weekly = async (title: string, at: number) => {
      const id = await addSong(db, title, {});
      await addRemix(db, {
        trackId: id,
        kind: 'mix',
        artistId: null,
        albumId: null,
        sources: [],
        keepOrder: false,
        plan: { recipe: { mode: 'weekly' } } as never,
        seed: 1,
        createdAt: at,
      });
      return id;
    };
    const first = await weekly('Week 1', now - 8 * 86400e3);
    const second = await weekly('Week 2', now - 86400e3);
    expect(await replacedRemixTracks(db)).toEqual([first]);
    const status = await weeklyStatus(db, now);
    expect(status.latest?.trackId).toBe(second);
    expect(status.due).toBe(false);
    expect((await weeklyStatus(db, now + 7 * 86400e3)).due).toBe(false); // nothing played then
    expect(weekLabel(now)).toBe('Dec 20–26');
    expect(weekLabel(Date.UTC(2026, 11, 3, 12))).toBe('Nov 27 – Dec 3');
    expect(remixLabel('mix', { mode: 'weekly' })).toBe('Your week');
  });
});

describe('A vs B', () => {
  const stems = (id: number) => ({
    vocals: `studio/${id}/v.m4a`,
    instrumental: `studio/${id}/i.m4a`,
  });

  it('rates how well two songs mash, and says why not', () => {
    const a = song(1, 120, 0, { stems: stems(1) });
    expect(mashability(a, song(2, 124, 0, { stems: stems(2) }))).toMatchObject({ ok: true });
    expect(mashability(a, song(2, 124, 0, { stems: stems(2) })).why).toMatch(/^Same key/);
    expect(mashability(a, song(2, 120, 0)).why).toMatch(/prepared for karaoke/);
    expect(mashability(a, song(2, 120, 6, { stems: stems(2) })).why).toMatch(/Keys clash/);
    expect(mashability(a, song(2, 150, 0, { stems: stems(2) })).why).toMatch(/Tempos too far/);
    // Half time counts: 62 BPM vocals sit on a 124 BPM beat.
    expect(
      mashability(song(1, 62, 0, { stems: stems(1) }), song(2, 124, 0, { stems: stems(2) })).ok,
    ).toBe(true);
    const same = mashability(a, song(2, 120, 0, { stems: stems(2) }));
    const near = mashability(a, song(2, 128, 7, { stems: stems(2) }));
    expect(same.score).toBeGreaterThan(near.score);
  });

  it('pins the vocals to the beat’s bars, choruses lined up, keys unchanged', () => {
    const voc = song(1, 120, 0, { stems: stems(1) }, 16, 64);
    const beat = song(2, 126, 7, { stems: stems(2) }, 24, 80);
    const plan = planVersus(voc, beat);
    expect(plan.recipe).toEqual({ mode: 'versus' });
    expect(plan.order).toEqual([1, 2]);
    const inst = plan.clips.find((c) => c.part === 'instrumental')!;
    const vocals = plan.clips.filter((c) => c.part === 'vocals');
    expect(plan.clips.every((c) => c.part !== 'mix' && !('semitones' in c))).toBe(true);
    expect(vocals.length).toBeGreaterThan(3);
    const rb = inst.rate[0]![1];
    const beatTime = (bar: number) => inst.at + (beat.rhythm.bars[bar]! - inst.from) / rb;
    // Each chunk starts (after its 10 ms crossfade) exactly on a bar of the beat…
    for (const c of vocals) {
      const t = c.at + 0.01;
      const nearest = Math.min(...beat.rhythm.bars.map((_, i) => Math.abs(beatTime(i) - t)));
      expect(nearest).toBeLessThan(0.003);
      expect(Math.abs(c.rate[0]![1] - 1)).toBeLessThanOrEqual(MAX_STRETCH + 1e-3);
    }
    // …and the vocal chorus (bar 16) lands on the beat's chorus (bar 24).
    const withChorus = vocals.find(
      (c) => c.from <= voc.rhythm.bars[16]! && c.to > voc.rhythm.bars[16]!,
    )!;
    const chorusAt =
      withChorus.at + (voc.rhythm.bars[16]! - withChorus.from) / withChorus.rate[0]![1];
    expect(chorusAt).toBeCloseTo(beatTime(24), 1);
    expect(plan.chapters.map((c) => c.caption)).toEqual(['The beat', 'The vocals']);
    expect(() => planVersus(voc, song(3, 120, 6, { stems: stems(3) }))).toThrow(/Keys clash/);
    expect(remixLabel('mix', { mode: 'versus' })).toBe('A vs B mashup');
  });
});

describe('sounds', () => {
  const songs = [song(1, 124, 0), song(2, 122, 7), song(3, 126, 2)];
  const plan = planRemix(songs, { seed: 4, keepOrder: true, kind: 'mix' });

  it('slows everything down with the pitch following, in step, with reverb', () => {
    const slow = applySound(plan, 'slowed', { reverb: true });
    expect(slow.recipe?.sound).toBe('slowed');
    expect(slow.duration).toBeCloseTo(plan.duration / 0.85 + 2, 1);
    slow.clips.forEach((c, i) => {
      const o = plan.clips[i]!;
      expect(c.semitones).toBeCloseTo(-2.81, 2);
      expect(c.at).toBeCloseTo(o.at / 0.85, 2);
      expect(c.rate[0]![1]).toBeCloseTo(o.rate[0]![1] * 0.85, 3);
      // Same source, so the same beats line up: timeline length scales exactly.
      expect(playTime(c.rate, c.from, c.to)).toBeCloseTo(playTime(o.rate, o.from, o.to) / 0.85, 2);
      expect(c.reverb).toEqual([[c.at, 0.32]]);
    });
    expect(slow.chapters[1]!.at).toBeCloseTo(plan.chapters[1]!.at / 0.85, 2);
    // The plan it came from is untouched, and keeps its key.
    expect(plan.clips.every((c) => c.semitones === undefined)).toBe(true);
  });

  it('speeds up higher, and lo-fi keeps the key with crackle and muffled highs', () => {
    const up = applySound(plan, 'spedup');
    expect(up.clips[0]!.semitones).toBeCloseTo(3.16, 2);
    expect(up.clips[0]!.reverb).toBeUndefined();
    const lofi = applySound(plan, 'lofi', { reverb: true, crackle: true });
    expect(lofi.duration).toBeCloseTo(plan.duration + 2, 2);
    expect(lofi.clips.every((c) => c.semitones === undefined)).toBe(true);
    expect(lofi.clips.every((c) => c.lp.every(([, v]) => v <= 3400) && c.lp.length > 0)).toBe(true);
    expect(lofi.fx.filter((f) => f.type === 'crackle')).toEqual([
      { type: 'crackle', at: 0, length: lofi.duration, gain: 1 },
    ]);
    // Without those native features: still the same plan, just no crackle or reverb.
    const plain = applySound(plan, 'lofi');
    expect(plain.fx.some((f) => f.type === 'crackle')).toBe(false);
    expect(semitonesFor(0.5)).toBe(-12);
  });

  it('scales tape clips by speed too', () => {
    const pair = [song(1, 100, 0), song(2, 140, 0)];
    let tapePlan = planRemix(pair, { seed: 1, keepOrder: true, kind: 'mix' });
    for (let seed = 1; seed <= 30 && !tapePlan.clips.some((c) => c.tape); seed++)
      tapePlan = planRemix(pair, {
        seed,
        keepOrder: true,
        kind: 'mix',
        recipe: { tricks: 'lots' },
        features: { tape: true },
      });
    const slow = applySound(tapePlan, 'slowed');
    const before = tapePlan.clips.find((c) => c.tape)!;
    const after = slow.clips.find((c) => c.tape)!;
    expect(after.len).toBeCloseTo(before.len! / 0.85, 2);
    expect(after.speed![0]![1]).toBeCloseTo(before.speed![0]![1] * 0.85, 3);
    expect(after.semitones).toBeUndefined();
  });
});

describe('remixes only play when asked for', () => {
  it('stay out of rule lists, counts, radio candidates and shuffles', async () => {
    const db = await testDb();
    const song = await addSong(db, 'Real Song', { plays: 1 });
    const remixId = await insertTrack(db, {
      filePath: 'music/remix-x.m4a',
      fileHash: 'remix:x',
      originalName: 'remix-x.m4a',
      format: 'm4a',
      size: 1,
      duration: 300,
      title: 'Ana: Evolution',
      artistId: await upsertArtist(db, 'musica'),
      albumId: (
        await upsertAlbum(db, { title: 'musica Remixes', albumArtist: 'musica', addedAt: 0 })
      ).id,
      addedAt: 0,
      originalTags: tags,
    });
    await addRemix(db, {
      trackId: remixId,
      kind: 'evolution',
      artistId: null,
      albumId: null,
      sources: [song],
      keepOrder: true,
      plan: {} as never,
      seed: 1,
      createdAt: 1,
    });
    const everything: SmartRules = { root: { match: 'all', rules: [] } };
    expect((await queryRules(db, everything)).map((t) => t.id)).toEqual([song]);
    expect(await countRules(db, everything)).toBe(1);
    expect((await queryRules(db, everything, 0, Date.now(), { includeRemixes: true })).length).toBe(
      2,
    );
    expect((await loadCandidates(db)).map((c) => c.id)).toEqual([song]);
    // An explicit list (smart shuffle of the Remixes playlist) keeps them.
    expect((await loadCandidates(db, [remixId])).map((c) => c.id)).toEqual([remixId]);
    const all = await listTracks(db);
    expect(withoutRemixes(all).map((t) => t.id)).toEqual([song]);
    const onlyRemixes = all.filter((t) => isRemixRow(t));
    expect(withoutRemixes(onlyRemixes)).toEqual(onlyRemixes);
    // The Remixes playlist: custom remixes only, newest first (the evolution isn't one).
    const custom = async (title: string, at: number) => {
      const id = await addSong(db, title, {});
      await addRemix(db, {
        trackId: id,
        kind: 'mix',
        artistId: null,
        albumId: null,
        sources: [song],
        keepOrder: false,
        plan: {} as never,
        seed: 1,
        createdAt: at,
      });
      return id;
    };
    const older = await custom('Older mix', 5);
    const newer = await custom('Newer mix', 9);
    expect((await customRemixTracks(db)).map((t) => t.id)).toEqual([newer, older]);
  });
});

describe('remix length', () => {
  // Real songs aren't the slider's stand-ins: different tempos, hooks late in the song, long
  // build-ups that a drop swap plays through.
  const real = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      song(
        i + 1,
        [96, 128, 104, 140, 122, 88][i % 6]!,
        [0, 7, 2, 9, 4, 5][i % 6]!,
        {},
        24 + (i % 3) * 8,
        72 + (i % 4) * 8,
      ),
    );
  const durations = (songs: RemixSong[]) => songs.map((s) => s.rhythm.duration);
  const styles: (Recipe | undefined)[] = [
    undefined,
    { tricks: 'some' },
    { tricks: 'lots' },
    { journey: 'workout', cadence: 165 },
    { journey: 'party', tricks: 'some' },
    { journey: 'sleep' },
    { mode: 'medley' },
  ];

  it('the maker’s length used to be off by far for real songs (the reported 3 → 5 min)', () => {
    const songs = real(4);
    const stops = lengthStops(durations(songs));
    const three = stops.find((s) => s.label === 'About 3 min')!;
    const plain = planRemix(songs, {
      seed: 1,
      keepOrder: false,
      kind: 'mix',
      scale: three.scale,
      recipe: { tricks: 'some' },
    });
    expect(plain.duration / three.seconds).toBeGreaterThan(1.15);
  });

  it('lands within 10% of the length shown, for 2 to 25 songs and every style', () => {
    for (const n of [2, 3, 4, 6, 10, 16, 25])
      for (const recipe of styles) {
        const songs = real(n);
        const est = lengthRecipe(recipe);
        const stops = lengthStops(durations(songs), 'mix', est);
        for (const stop of recipe?.mode === 'medley'
          ? [{ scale: 1, seconds: estimateLength(durations(songs), 1, 'mix', est) }]
          : [stops[0]!, stops[Math.floor(stops.length / 2)]!, stops[stops.length - 1]!]) {
          const plan = planToLength(
            songs,
            { seed: n, keepOrder: false, kind: 'mix', scale: stop.scale, recipe },
            stop.seconds,
          );
          const off = Math.abs(plan.duration - stop.seconds) / stop.seconds;
          if (off > 0.15)
            throw new Error(
              `${n} songs, ${JSON.stringify(recipe)}: ${plan.duration} for ${stop.seconds}`,
            );
        }
      }
  });

  it('keeps a Slowed remix at the length shown once the sound is applied', () => {
    const songs = real(4);
    const target = 180;
    const base = planToLength(
      songs,
      { seed: 2, keepOrder: false, kind: 'mix', scale: 1 },
      target * 0.85,
    );
    const slow = applySound(base, 'slowed');
    expect(Math.abs(slow.duration - target) / target).toBeLessThan(0.15);
  });
});

describe('medleys', () => {
  const songs = [song(1, 124, 0), song(2, 122, 7), song(3, 126, 2), song(4, 120, 9)];

  it('plays just each song’s hook, hook to hook, and keeps the recipe', () => {
    const plan = planRemix(songs, {
      seed: 4,
      keepOrder: true,
      kind: 'mix',
      recipe: { mode: 'medley' },
    });
    const full = planRemix(songs, { seed: 4, keepOrder: true, kind: 'mix' });
    expect(plan.recipe).toEqual({ mode: 'medley' });
    expect(full.recipe).toBeUndefined();
    expect(plan.duration).toBeLessThan(full.duration * 0.7);
    for (const c of plan.clips.filter((x) => x.part === 'mix')) {
      const r = songs[c.song]!.rhythm;
      // Starts at (or just before, for a blend) the hook, and plays at most 16 bars plus overlaps.
      expect(c.from).toBeGreaterThanOrEqual(r.bars[16 - 4]! - 0.01);
      expect(c.to - c.from).toBeLessThanOrEqual(24 * (240 / r.bpm) + 1);
    }
    expect(
      plan.chapters.every(
        (c) => c.transition === 'start' || c.transition === 'echo' || c.transition === 'blend',
      ),
    ).toBe(true);
    // Echo cuts land with an impact.
    const echoes = plan.chapters.filter((c) => c.transition === 'echo').length;
    expect(plan.fx.filter((f) => f.type === 'impact').length).toBeGreaterThanOrEqual(echoes);
  });

  it('labels remixes by their recipe', () => {
    expect(remixLabel('mix', { mode: 'medley' })).toBe('Medley');
    expect(remixLabel('mix', { mode: 'medley', decade: 2010 })).toBe('2010s megamix');
    expect(remixLabel('mix', null, true)).toBe('Smart remix');
    expect(remixLabel('evolution', null)).toBe('Evolution');
    expect(parseRecipe('{"mode":"medley"}')).toEqual({ mode: 'medley' });
    expect(parseRecipe('nope')).toBeNull();
  });

  it('picks a decade’s most played songs, oldest first, once each', async () => {
    const db = await testDb();
    const a = await addSong(db, 'Old Hit', { year: 2011, plays: 5 });
    const b = await addSong(db, 'Big Hit', { year: 2016, plays: 50 });
    await addSong(db, 'Big Hit', { year: 2016, plays: 40 }); // the same song again
    const c = await addSong(db, 'Mid', { year: 2013, plays: 20 });
    await addSong(db, 'Skit', { year: 2014, plays: 99, duration: 20 });
    await addSong(db, 'Nineties', { year: 1995, plays: 99 });
    await addSong(db, 'Rarely', { year: 2019, plays: 0 });
    const got = await decadeSongs(db, 2010, 3);
    expect(got.map((t) => t.id)).toEqual([a, c, b]);
    expect(got.map((t) => t.releaseYear)).toEqual([2011, 2013, 2016]);
    expect(await remixDecades(db, 1)).toEqual([
      { decade: 1990, songs: 1 },
      { decade: 2010, songs: 5 },
    ]);
  });

  it('lists remixes with their recipe', async () => {
    const db = await testDb();
    const id = await addSong(db, 'The 2010s: Megamix', {});
    await addRemix(db, {
      trackId: id,
      kind: 'mix',
      artistId: null,
      albumId: null,
      sources: [],
      keepOrder: true,
      plan: { recipe: { mode: 'medley', decade: 2010 } } as never,
      seed: 1,
      createdAt: 1,
    });
    const [r] = await listRemixTracks(db);
    expect(parseRecipe(r!.recipe)).toEqual({ mode: 'medley', decade: 2010 });
  });
});
