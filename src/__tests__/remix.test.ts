import {
  analyzeFeatures,
  analyzeRhythm,
  detectKey,
  extractFeatures,
  lyricChorus,
  parseFeatures,
  RATE,
  type Rhythm,
  segmentBars,
} from '../remix/analyze';
import {
  camelot,
  keyDistance,
  MAX_STRETCH,
  planRemix,
  playTime,
  type RemixSong,
  tempoMatch,
} from '../remix/plan';
import { parseLyrics } from '../lyrics/lrc';
import { albumYear, cleanTitle, songYear } from '../online/years';
import { remixLyrics } from '../remix/lyrics';
import {
  albumRemixSongs,
  eraAlternatives,
  eraCaption,
  insertEra,
  MAX_SONGS,
  missingEras,
  keptEras,
  pickEras,
  sortEras,
  swapCaption,
} from '../remix/select';
import { defaultStop, lengthStops } from '../remix/length';

/** Clicks at `bpm` from `t0`, accented (with a low thump) on every 4th beat. */
function clickTrack(bpm: number, seconds: number, t0 = 0.5): Float32Array {
  const pcm = new Float32Array(RATE * seconds);
  let seed = 1;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let k = 0; ; k++) {
    const t = t0 + (k * 60) / bpm;
    if (t > seconds - 0.2) break;
    const i0 = Math.round(t * RATE);
    const down = k % 4 === 0;
    for (let i = 0; i < 1600 && i0 + i < pcm.length; i++) {
      const env = Math.exp(-i / 200);
      pcm[i0 + i] =
        pcm[i0 + i]! +
        env *
          ((down ? 1 : 0.3) * Math.sin((2 * Math.PI * 80 * i) / RATE) + 0.4 * noise()) *
          (down ? 1 : 0.5);
    }
  }
  return pcm;
}

describe('remix analysis', () => {
  it('finds tempo, a steady grid and the downbeat of a click track', async () => {
    const r = await analyzeRhythm(clickTrack(123, 30));
    expect(Math.abs(r.bpm - 123)).toBeLessThan(0.5);
    expect(r.steady).toBe(true);
    expect(Math.abs(r.bars[0]! - 0.5)).toBeLessThan(0.03);
    // Bars are 4 beats apart.
    expect(Math.abs(r.bars[1]! - r.bars[0]! - 240 / 123)).toBeLessThan(0.01);
  });

  it('reads native features the same as computing them in JS', async () => {
    const pcm = clickTrack(100, 12);
    const raw = await extractFeatures(pcm);
    // Serialize like Features.kt / Features.swift.
    const arrays = [raw.flux, raw.low, raw.bands, raw.rms, raw.chroma, raw.weight];
    const buf = new ArrayBuffer(12 + arrays.reduce((s, a) => s + a.length * 4, 0));
    const view = new DataView(buf);
    view.setInt32(0, raw.samples, true);
    view.setInt32(4, raw.n, true);
    view.setInt32(8, raw.n2, true);
    let off = 12;
    for (const a of arrays)
      for (const v of a) {
        view.setFloat32(off, v, true);
        off += 4;
      }
    const parsed = parseFeatures(buf);
    expect(parsed.n).toBe(raw.n);
    expect(Array.from(parsed.chroma)).toEqual(Array.from(raw.chroma));
    expect(await analyzeFeatures(parsed)).toEqual(await analyzeRhythm(pcm));
  });

  it('detects major and minor keys', () => {
    // C major: C E G strong, the rest of the scale present.
    const cMajor = [5, 0.2, 2, 0.2, 4, 2, 0.2, 4.5, 0.2, 2, 0.2, 1.5];
    expect(detectKey(cMajor)).toMatchObject({ key: 0, minor: false });
    // A minor: A C E strong.
    const aMinor = [4, 0.2, 1.5, 0.2, 4, 1.5, 0.2, 1.5, 1, 5, 0.2, 1.5];
    expect(detectKey(aMinor)).toMatchObject({ key: 9, minor: true });
  });

  it('cuts bars into phrases at novelty peaks', () => {
    const nov = Array.from({ length: 32 }, (_, b) => (b > 0 && b % 8 === 0 ? 1 : 0.02));
    expect(segmentBars(nov)).toEqual([
      [0, 8],
      [8, 16],
      [16, 24],
      [24, 32],
    ]);
  });

  it('finds the chorus in synced lyrics', () => {
    const line = (start: number, text: string) => ({ start, end: start + 3, text });
    const lines = [
      line(10, 'First verse here'),
      line(14, 'Something else'),
      line(20, 'This is the chorus'),
      line(23, 'Sing it again now'),
      line(30, 'Second verse words'),
      line(40, 'This is the chorus!'),
      line(43, 'sing it again, now'),
    ];
    expect(lyricChorus(lines)).toEqual([
      [20, 26],
      [40, 46],
    ]);
  });
});

/** A steady song: `bars` bars at `bpm`, an 8-bar chorus at `chorus`. */
function song(
  id: number,
  bpm: number,
  key: number,
  minor = false,
  opts: Partial<RemixSong> = {},
  chorus = 16,
  nBars = 48,
): RemixSong {
  const beat = 60 / bpm;
  const beats = Array.from({ length: nBars * 4 }, (_, i) => 1 + i * beat);
  const bars = beats.filter((_, i) => i % 4 === 0);
  const energy = bars.map((_, b) => (b >= chorus && b < chorus + 8 ? 0.95 : 0.5));
  const segs: Rhythm['segments'] = [];
  for (let b = 0; b < nBars; b += 8)
    segs.push({
      start: b,
      end: b + 8,
      label: b === chorus ? 'chorus' : 'verse',
      energy: b === chorus ? 0.95 : 0.5,
      repeat: b === chorus ? 1 : 0.3,
      hook: b === chorus ? 0.95 : b === 0 ? 0.1 : 0.4,
    });
  const rhythm: Rhythm = {
    version: 1,
    duration: 1 + nBars * 4 * beat + 4,
    bpm,
    steady: true,
    beats,
    bars,
    key,
    minor,
    keyConfidence: 0.8,
    loudness: -10,
    energy,
    segments: segs,
  };
  return {
    id,
    title: `Song ${id}`,
    artist: 'A',
    path: `music/${id}.mp3`,
    rhythm,
    plays: 0,
    favorite: false,
    ...opts,
  };
}

describe('remix planning', () => {
  it('knows the Camelot wheel and tempo matches', () => {
    expect(camelot(0, false)).toBe(8); // C major = 8B
    expect(camelot(9, true)).toBe(8); // A minor = 8A
    expect(keyDistance(0, false, 9, true)).toBe(1);
    expect(keyDistance(0, false, 7, false)).toBe(1);
    expect(keyDistance(0, false, 6, false)).toBe(6);
    expect(tempoMatch(150, 75)).toEqual({ k: 2, gap: 0 });
    expect(tempoMatch(120, 122).k).toBe(1);
  });

  it('integrates tempo ramps exactly', () => {
    expect(playTime([[0, 2]], 0, 10)).toBeCloseTo(5);
    // Linear ramp 1 → 2 over 10 s of source: ∫ ds / (1 + s/10) = 10 ln 2.
    expect(
      playTime(
        [
          [0, 1],
          [10, 2],
        ],
        0,
        10,
      ),
    ).toBeCloseTo(10 * Math.log(2));
  });

  const songs = [song(1, 124, 0), song(2, 120, 7), song(3, 128, 9, true), song(4, 122, 2)];

  it('is deterministic for a seed and keeps stretches small and keys as they are', () => {
    const a = planRemix(songs, { seed: 7, keepOrder: false, kind: 'mix' });
    expect(planRemix(songs, { seed: 7, keepOrder: false, kind: 'mix' })).toEqual(a);
    expect(a.order).toHaveLength(4);
    for (const c of a.clips) {
      for (const [, r] of c.rate) expect(Math.abs(r - 1)).toBeLessThanOrEqual(MAX_STRETCH + 1e-3);
      expect(c).not.toHaveProperty('semitones');
    }
    const at = a.chapters.map((c) => c.at);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
    expect(a.duration).toBeGreaterThan(60);
  });

  it('lines up the bars of overlapping songs', () => {
    const plan = planRemix(songs, { seed: 3, keepOrder: true, kind: 'mix' });
    const mix = plan.clips.filter((c) => c.part === 'mix');
    let checked = 0;
    for (let i = 1; i < mix.length; i++) {
      const prev = mix[i - 1]!;
      const next = mix[i]!;
      if (plan.chapters[i]!.transition !== 'blend' && plan.chapters[i]!.transition !== 'filter')
        continue;
      // The incoming song starts on a bar of the outgoing one.
      const a = songs[prev.song]!.rhythm;
      const tBars = a.bars.map((s) => prev.at + playTime(prev.rate, prev.from, s));
      const nearest = Math.min(...tBars.map((t) => Math.abs(t - next.at)));
      expect(nearest).toBeLessThan(0.002);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('keeps the given order for evolution and album remixes', () => {
    const shuffled = [songs[3]!, songs[0]!, songs[2]!, songs[1]!];
    expect(planRemix(shuffled, { seed: 1, keepOrder: false, kind: 'evolution' }).order).toEqual([
      4, 1, 3, 2,
    ]);
    expect(planRemix(shuffled, { seed: 1, keepOrder: true, kind: 'album' }).order).toEqual([
      4, 1, 3, 2,
    ]);
  });

  it('echoes out between songs whose tempos can’t be matched', () => {
    const plan = planRemix([song(1, 100, 0), song(2, 140, 0)], {
      seed: 1,
      keepOrder: true,
      kind: 'mix',
    });
    expect(plan.chapters[1]!.transition).toBe('echo');
    for (const c of plan.clips) expect(c.rate.every(([, r]) => r === 1)).toBe(true);
  });

  it('makes mashups from separated parts', () => {
    const stems = (id: number) => ({
      vocals: `studio/${id}/vocals.m4a`,
      instrumental: `studio/${id}/instrumental.m4a`,
    });
    const pair = [
      song(1, 120, 0, false, { stems: stems(1) }),
      song(2, 121, 0, false, { stems: stems(2) }),
    ];
    const kinds = new Set<string>();
    for (let seed = 1; seed <= 12; seed++) {
      const plan = planRemix(pair, { seed, keepOrder: true, kind: 'mix' });
      kinds.add(plan.chapters[1]!.transition);
      if (plan.chapters[1]!.transition === 'mashup') {
        const parts = plan.clips.map((c) => `${c.song}:${c.part}`);
        expect(parts).toContain('0:vocals');
        expect(parts).toContain('1:instrumental');
      }
    }
    expect(kinds.has('mashup')).toBe(true);
  });

  it('gives each song less time in a bigger remix', () => {
    const many = Array.from({ length: 10 }, (_, i) =>
      song(i + 1, 120 + (i % 3), [0, 7, 2, 9][i % 4]!, i % 4 === 3),
    );
    const small = planRemix(many.slice(0, 2), { seed: 1, keepOrder: true, kind: 'mix' });
    const big = planRemix(many, { seed: 1, keepOrder: true, kind: 'mix' });
    expect(big.duration / 10).toBeLessThan(small.duration / 2);
  });

  it('makes remixes as short or long as asked', () => {
    const four = Array.from({ length: 4 }, (_, i) =>
      song(i + 1, 116 + i * 3, [0, 7, 2, 9][i]!, false, {}, 40, 100),
    );
    const at = (scale: number) => planRemix(four, { seed: 3, keepOrder: true, kind: 'mix', scale });
    const short = at(0.3);
    const normal = at(1);
    const long = at(2);
    expect(short.duration).toBeLessThan(normal.duration * 0.5);
    expect(long.duration).toBeGreaterThan(normal.duration * 1.5);
    expect(short.scale).toBe(0.3);
    expect(normal.scale).toBeUndefined();
    // Every song still plays, short or not.
    expect(new Set(short.clips.map((c) => c.song)).size).toBe(4);
  });

  it('offers whole-minute lengths for the songs picked', () => {
    const stops = lengthStops([210, 200]);
    expect(stops[0]!.label).toBe('About 1 min');
    expect(new Set(stops.map((s) => s.label)).size).toBe(stops.length);
    for (let i = 1; i < stops.length; i++)
      expect(stops[i]!.seconds).toBeGreaterThan(stops[i - 1]!.seconds);
    expect(stops[defaultStop(stops)]!.scale).toBe(1);
    // More songs: the shortest remix is longer.
    expect(lengthStops(Array(12).fill(210))[0]!.seconds).toBeGreaterThan(stops[0]!.seconds);
  });

  it('moves each song’s synced lyrics to where they play in the mix', () => {
    const pair = [song(1, 124, 0), song(2, 120, 7)];
    const plan = planRemix(pair, { seed: 2, keepOrder: true, kind: 'mix' });
    // A line every 2 s through each song.
    const lyrics = new Map(
      pair.map((s) => [
        s.id,
        Array.from({ length: Math.floor(s.rhythm.duration / 2) }, (_, i) => ({
          time: i * 2,
          text: `S${s.id} line ${i}`,
        })),
      ]),
    );
    expect(remixLyrics(plan, new Map())).toBeNull();
    const parsed = parseLyrics(remixLyrics(plan, lyrics, 'Mix')!);
    expect(parsed.synced).toBe(true);
    const sung = parsed.lines.filter((l) => l.text);
    expect(sung.length).toBeGreaterThan(10);
    // Each line lands where its source moment plays (through the clip's tempo ride).
    for (const l of sung) {
      const [, id, n] = /^S(\d) line (\d+)$/.exec(l.text)!;
      const clip = plan.clips.find((c) => c.part === 'mix' && pair[c.song]!.id === Number(id))!;
      const src = Number(n) * 2;
      expect(l.time).toBeCloseTo(clip.at + playTime(clip.rate, clip.from, src), 1);
      expect(src).toBeGreaterThanOrEqual(clip.from);
      expect(src).toBeLessThan(clip.to);
    }
    // Song 1 gives way to song 2 around the transition, not long after.
    const last1 = Math.max(...sung.filter((l) => l.text.startsWith('S1')).map((l) => l.time));
    const first2 = Math.min(...sung.filter((l) => l.text.startsWith('S2')).map((l) => l.time));
    expect(last1).toBeLessThan(first2 + 10);
  });
});

describe('remix song choice', () => {
  const era = (id: number, year: number, album: string | null, playCount = 0, favorite = 0) => ({
    id,
    title: `S${id}`,
    year,
    album,
    albumId: album ? album.length : null,
    playCount,
    favorite,
    duration: 200,
  });

  it('splits an album that spans years (a compilation) by year', () => {
    const eras = pickEras([
      era(1, 2010, 'Singles'),
      era(2, 2014, 'Singles'),
      era(3, 2014, 'Singles', 4),
    ]);
    expect(eras.map((e) => [e.song.id, e.caption])).toEqual([
      [1, '2010'],
      [3, '2014'],
    ]);
  });

  it('picks the most played song of each album, oldest first', () => {
    const eras = pickEras([
      era(3, 2012, 'Red', 1),
      era(4, 2012, 'Red', 9),
      era(1, 2008, 'Fearless'),
      era(5, 2019, null),
    ]);
    expect(eras.map((e) => [e.song.id, e.caption])).toEqual([
      [1, '2008 · Fearless'],
      [4, '2012 · Red'],
      [5, '2019'],
    ]);
  });

  it('offers songs from the same album or year to swap in, with fitting captions', () => {
    const songs = [
      era(1, 2008, 'Fearless'),
      era(3, 2012, 'Red', 1),
      era(4, 2012, 'Red', 9),
      era(6, 2012, 'Red'),
      era(7, 2014, '1989'),
      era(8, 2012, 'Other', 2),
      era(9, 2012, null),
    ];
    const pick = { song: songs[2]!, caption: '2012 · Red' };
    const others = eraAlternatives(songs, pick.song, new Set([1, 4]));
    expect(others.map((s) => s.id)).toEqual([3, 6, 8, 9]);
    expect(swapCaption(songs[1]!, pick)).toBe('2012 · Red');
    expect(swapCaption(songs[5]!, pick)).toBe('2012 · Other');
    expect(swapCaption(songs[6]!, pick)).toBe('2012');
  });

  it('spreads many eras out, keeping the first and last', () => {
    const songs = Array.from({ length: 20 }, (_, i) => era(i + 1, 2000 + i, null));
    const eras = pickEras(songs, 5);
    expect(eras.map((e) => e.song.year)).toEqual([2000, 2005, 2010, 2014, 2019]);
  });

  it('groups singles by year, not as album eras', () => {
    const single = (id: number, year: number, title: string) => ({
      ...era(id, year, title),
      single: 1,
    });
    const eras = pickEras([
      era(1, 2008, 'Fearless'),
      single(2, 2009, 'Hey'),
      single(3, 2011, 'Yo'),
      single(4, 2011, 'Hi'),
    ]);
    expect(eras.map((e) => e.caption)).toEqual([
      '2008 · Fearless',
      '2009 · Single',
      '2011 · Singles',
    ]);
    expect(eraCaption(single(5, 2013, 'Solo'))).toBe('2013 · Single');
  });

  it('makes songs added to an album in a later year their own era', () => {
    const on = (id: number, year: number, albumYear: number | null, playCount = 0) => ({
      ...era(id, year, 'Deep', playCount),
      albumYear,
    });
    const songs = [
      era(1, 2022, 'Holy Fvck'),
      on(2, 2025, 2025, 3),
      on(3, 2025, 2025),
      on(4, 2026, 2025, 1),
      on(5, 2026, 2025),
    ];
    expect(pickEras(songs).map((e) => [e.song.id, e.caption])).toEqual([
      [1, '2022 · Holy Fvck'],
      [2, '2025 · Deep'],
      [4, '2026 · Deep'],
    ]);
    // An evolution made with only the album's first year offers the later songs as their own era.
    expect(missingEras(songs, [1, 2]).map((e) => [e.song.id, e.caption])).toEqual([
      [4, '2026 · Deep'],
    ]);
    // Swapping across the album's years shows the song's own year.
    const first = { song: songs[1]!, caption: '2025 · Deep' };
    expect(swapCaption(songs[4]!, first)).toBe('2026 · Deep');
    expect(swapCaption(songs[2]!, first)).toBe('2025 · Deep');
    // A Dec/Jan album (songs tagged a year either side, album year the later one) stays one era.
    const newYear = [on(6, 2024, 2025), on(7, 2025, 2025, 2), era(8, 2020, 'Old')];
    expect(pickEras(newYear).map((e) => e.caption)).toEqual(['2020 · Old', '2024 · Deep']);
    // Without an album year it stays one era, as before.
    expect(pickEras([on(9, 2025, null), on(10, 2026, null)]).map((e) => e.caption)).toEqual([
      '2025 · Deep',
    ]);
  });

  it('lists eras left out of an evolution, new ones flagged, and adds them back in year order', () => {
    const made = 1_000;
    const songs = [
      { ...era(1, 2008, 'Fearless'), addedAt: 10 },
      { ...era(2, 2010, 'Speak'), addedAt: 10 },
      { ...era(3, 2012, 'Red'), addedAt: 10 },
      // Uploaded after the remix, but released between the eras it has.
      { ...era(4, 2009, 'Sp'), addedAt: 2_000 },
      { ...era(5, 2014, '1989'), addedAt: 2_000 },
    ];
    // Speak was removed from the evolution.
    const remix = pickEras(songs.slice(0, 3)).filter((e) => e.song.id !== 2);
    const left = missingEras(
      songs,
      remix.map((e) => e.song.id),
      made,
    );
    expect(left.map((e) => [e.caption, e.isNew])).toEqual([
      ['2009 · Sp', true],
      ['2010 · Speak', false],
      ['2014 · 1989', true],
    ]);
    const all = left.reduce(insertEra, remix);
    expect(all.map((e) => e.caption)).toEqual([
      '2008 · Fearless',
      '2009 · Sp',
      '2010 · Speak',
      '2012 · Red',
      '2014 · 1989',
    ]);
  });

  it('re-groups a saved evolution by its songs’ current years: in order, one song per era', () => {
    // Katy Perry's evolution on the iPhone: made when Firework, The One That Got Away and Part Of
    // Me were dated 2010–2012; their files' tags (2024) later replaced that, so the saved order
    // read 2008, 2024, 2024, 2024, 2013, 2017. "teenage dreams" spans 2010–2024, so it goes by year.
    const songs = [
      era(182, 2008, 'one of the boys'),
      era(254, 2010, 'teenage dreams'),
      era(261, 2024, 'teenage dreams', 3),
      era(253, 2024, 'teenage dreams', 7),
      era(264, 2024, 'teenage dreams', 1),
      era(283, 2013, 'prism'),
      era(90, 2017, 'Witness'),
      era(366, 2020, 'smiles'),
      era(368, 2019, 'smiles'),
    ];
    const kept = keptEras(songs, [182, 261, 253, 264, 283, 90]);
    expect(kept.map((e) => [e.song.id, e.caption])).toEqual([
      [182, '2008 · one of the boys'],
      [283, '2013 · prism'],
      [90, '2017 · Witness'],
      [253, '2024'],
    ]);
    const swapped = sortEras(kept.map((e, i) => (i === 0 ? { ...e, caption: '2025' } : e)));
    expect(swapped.map((e) => e.caption.slice(0, 4))).toEqual(['2013', '2017', '2024', '2025']);
  });

  it('mixes an album’s full songs in album order', () => {
    const t = (id: number, duration: number, playCount = 0, longForm = 0) => ({
      id,
      duration,
      playCount,
      longForm,
    });
    expect(
      albumRemixSongs(
        [t(1, 200), t(2, 30), t(3, 180), t(4, 200), t(5, 3000, 0, 1)],
        new Set([4]),
      ).map((x) => x.id),
    ).toEqual([1, 3]);
    const long = Array.from({ length: MAX_SONGS + 5 }, (_, i) => t(i + 1, 200, i));
    const kept = albumRemixSongs(long, new Set());
    expect(kept).toHaveLength(MAX_SONGS);
    expect(kept[0]!.id).toBe(6);
  });
});

describe('release years', () => {
  it('cleans video-upload titles', () => {
    expect(cleanTitle('Demi Lovato - Let You Go (Official Lyric Video)', 'Demi Lovato')).toBe(
      'Let You Go',
    );
    expect(cleanTitle('Swish Swish (Audio) ft. Nicki Minaj')).toBe('Swish Swish');
    expect(cleanTitle("22 (Taylor's Version)")).toBe("22 (Taylor's Version)");
  });

  const reply = (body: unknown) =>
    (async () => ({ ok: true, status: 200, json: async () => body })) as unknown as typeof fetch;

  it('takes the first release of a confidently matched album', async () => {
    const fetchImpl = reply({
      'release-groups': [
        {
          title: 'Confident',
          score: 100,
          'first-release-date': '2015-10-16',
          'artist-credit': [{ name: 'Demi Lovato' }],
        },
        {
          title: 'Confident (Deluxe)',
          score: 90,
          'first-release-date': '2016-01-01',
          'artist-credit': [{ name: 'Demi Lovato' }],
        },
        {
          title: 'Confident',
          score: 95,
          'first-release-date': '1999',
          'artist-credit': [{ name: 'Someone Else' }],
        },
      ],
    });
    expect(await albumYear('Confident', 'Demi Lovato', fetchImpl)).toBe(2015);
  });

  it('takes a song’s earliest release and ignores weak matches', async () => {
    const fetchImpl = reply({
      recordings: [
        {
          title: 'Skyscraper',
          score: 100,
          'first-release-date': '2011-07-12',
          'artist-credit': [{ name: 'Demi Lovato' }],
        },
        {
          title: 'Skyscraper',
          score: 60,
          'first-release-date': '1990',
          'artist-credit': [{ name: 'Demi Lovato' }],
        },
        {
          title: 'Skyscraper (Remix)',
          score: 90,
          'first-release-date': '2012',
          'artist-credit': [{ name: 'Demi Lovato' }],
        },
      ],
    });
    expect(
      await songYear('Demi Lovato - Skyscraper (Official Video)', 'Demi Lovato', fetchImpl),
    ).toBe(2011);
    expect(await songYear('Nothing', 'Nobody', reply({ recordings: [] }))).toBeNull();
  });

  it('retries when MusicBrainz is busy and reports an outage as an error, not “no year”', async () => {
    const busy = { ok: false, status: 503, json: async () => ({}) };
    const found = {
      ok: true,
      status: 200,
      json: async () => ({
        'release-groups': [
          {
            title: 'Unbroken',
            score: 100,
            'first-release-date': '2011-09-20',
            'artist-credit': [{ name: 'Demi Lovato' }],
          },
        ],
      }),
    };
    let calls = 0;
    const flaky = (async () => (++calls === 1 ? busy : found)) as unknown as typeof fetch;
    expect(await albumYear('Unbroken', 'Demi Lovato', flaky)).toBe(2011);
    expect(calls).toBe(2);
    const down = (async () => busy) as unknown as typeof fetch;
    await expect(albumYear('Unbroken', 'Demi Lovato', down)).rejects.toThrow('HTTP 503');
  }, 20_000);
});
