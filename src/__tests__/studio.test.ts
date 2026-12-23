import { insertTrack, upsertAlbum, upsertArtist } from '../db/repos/library';
import {
  addRecording,
  deleteStudioAsset,
  getRecording,
  getStudioAsset,
  listRecordings,
  listStudioAssets,
  type Recording,
  saveStudioAsset,
  updateRecording,
} from '../db/repos/studio';
import type { Db } from '../db/types';
import { hzToMidi, karaokeLines, lineAt, melodyFromPitch } from '../studio/melody';
import { backingMix, layerMix, layerSpan, takeSpan } from '../studio/layers';
import { noteAt, pitchCredit, pitchDistance, ScoreKeeper, stars } from '../studio/scoring';
import { bestLag, onsetEnvelope } from '../studio/align';
import { clampSection, defaultSection, endAtLine, linesWithin, startAtLine } from '../studio/section';
import { testDb } from './fixtures/db';

const midiToHz = (m: number) => 440 * 2 ** ((m - 69) / 12);
const frames = (hz: number, n: number) => Array.from({ length: n }, () => hz);

describe('melody', () => {
  it('turns a sung pitch track into notes, ignoring glitches and short blips', () => {
    // 20 ms hop: A4 for 0.5 s (with one octave glitch), a breath, C5 for 0.4 s, a 40 ms blip.
    const pitch = [
      ...frames(440, 12),
      880,
      ...frames(440, 12),
      ...frames(0, 10),
      ...frames(midiToHz(72), 20),
      ...frames(0, 10),
      ...frames(300, 2),
    ];
    const notes = melodyFromPitch(pitch, 0.02);
    expect(notes).toHaveLength(2);
    expect(notes[0]![2]).toBeCloseTo(69, 1);
    expect(notes[0]![0]).toBe(0);
    expect(notes[0]![1]).toBeCloseTo(0.5, 1);
    expect(notes[1]![2]).toBeCloseTo(72, 1);
    expect(notes[1]![0]).toBeCloseTo(0.7, 1);
  });
});

describe('karaoke lyrics', () => {
  it('times music markers like ♪ but leaves them out of the lines to sing', () => {
    const lines = karaokeLines(
      [
        { time: 0, text: '♪' },
        { time: 4, text: 'Chrome hearts beating' },
        { time: 25, text: 'Nothing here' },
        { time: 31, text: '♪' },
      ],
      null,
      50,
    );
    expect(lines.map((l) => l.words.map((w) => w.text).join(' '))).toEqual([
      'Chrome hearts beating',
      'Nothing here',
    ]);
    expect(lines[1]!.end).toBeLessThanOrEqual(31);
    expect(defaultSection(lines, 50).end).toBeLessThan(35);
  });

  it('does not stretch the last line (or one before a solo) into the music after it', () => {
    const lines = karaokeLines(
      [
        { time: 30, text: 'I was dancing with the devil' },
        { time: 90, text: 'Out of control' },
      ],
      null,
      240,
    );
    expect(lines[0]!.end).toBeLessThan(40);
    expect(lines[1]!.end).toBeLessThan(97);
    expect(defaultSection(lines, 240)).toEqual({ start: 27, end: expect.any(Number) });
    expect(defaultSection(lines, 240).end).toBeLessThan(100);
  });

  const synced = [
    { time: 10, text: 'Hello darkness my old friend' },
    { time: 15, text: "I've come to talk with you again" },
  ];

  it('borrows word timings from what was heard, spreading words it missed', () => {
    const heard: [number, number, string][] = [
      [10.2, 10.6, 'Hello'],
      [10.7, 11.3, 'darkness,'],
      // "my" not heard
      [11.8, 12.1, 'old'],
      [12.2, 12.9, 'friend'],
      [15.1, 15.4, 'I'],
      [15.5, 15.8, 'come'],
      [16.0, 16.2, 'to'],
      [16.3, 16.6, 'talk'],
      [16.7, 16.9, 'with'],
      [17.0, 17.2, 'you'],
      [17.3, 18.0, 'again'],
    ];
    const lines = karaokeLines(synced, heard, 30);
    expect(lines).toHaveLength(2);
    expect(lines[0]!.start).toBe(10);
    expect(lines[0]!.words.map((w) => w.text)).toEqual([
      'Hello',
      'darkness',
      'my',
      'old',
      'friend',
    ]);
    expect(lines[0]!.words[0]!.start).toBeCloseTo(10.2);
    // "my" sits between "darkness" and "old".
    expect(lines[0]!.words[2]!.start).toBeGreaterThanOrEqual(11.3);
    expect(lines[0]!.words[2]!.end).toBeLessThanOrEqual(11.8 + 1e-9);
    // Lyric text is kept as written ("I've"), timed from the heard "I".
    expect(lines[1]!.words[0]!.text).toBe("I've");
    expect(lines[1]!.words[6]!.end).toBeCloseTo(18);
  });

  it('wipes evenly without heard words, times plain lyrics from them, and builds lines without lyrics', () => {
    const even = karaokeLines(synced, null, 30);
    expect(even[0]!.words[0]!.start).toBe(10);
    expect(even[0]!.words.at(-1)!.end).toBeLessThanOrEqual(15);

    const plain = karaokeLines(
      [
        { time: 0, text: 'one two' },
        { time: 0, text: 'three four' },
      ],
      [
        [5, 5.5, 'one'],
        [5.6, 6, 'two'],
        [9, 9.4, 'three'],
        [9.5, 10, 'four'],
      ],
      20,
    );
    expect(plain.map((l) => l.start)).toEqual([5, 9]);

    const fromWords = karaokeLines(
      null,
      [
        [1, 1.2, 'a'],
        [1.3, 1.5, 'b'],
        [4, 4.2, 'c'],
      ],
      10,
    );
    expect(fromWords.map((l) => l.words.map((w) => w.text).join(' '))).toEqual(['a b', 'c']);
    expect(lineAt(fromWords, 0.5)).toBe(-1);
    expect(lineAt(fromWords, 2)).toBe(0);
    expect(lineAt(fromWords, 4.1)).toBe(1);
  });
});

describe('scoring', () => {
  const melody: [number, number, number][] = [
    [0, 1, 60],
    [1, 2, 64],
  ];
  const lines = [
    { start: 0, end: 1, words: [{ start: 0, end: 1, text: 'la' }] },
    { start: 1, end: 2, words: [{ start: 1, end: 2, text: 'la' }] },
  ];

  it('counts pitch ignoring octaves and follows the key', () => {
    expect(pitchDistance(48, 60)).toBe(0);
    expect(pitchDistance(61, 60)).toBe(1);
    expect(pitchDistance(71, 60)).toBe(-1);
    expect(noteAt(melody, 1.5)![2]).toBe(64);
    expect(noteAt(melody, 2.5)).toBeNull();

    const k = new ScoreKeeper(melody, lines);
    for (let t = 0; t < 1; t += 0.05) expect(k.add(t, midiToHz(48), 0)).toBe(true); // an octave lower
    for (let t = 1; t < 2; t += 0.05) expect(k.add(t, midiToHz(68), 0)).toBe(false); // far off both notes
    expect(k.add(2.5, 440, 0)).toBeNull();
    expect(k.score).toBe(83); // half the time on pitch; ~60% counts as full marks
    expect(k.lineScores()).toEqual([100, 0]);

    const shifted = new ScoreKeeper(melody, lines);
    for (let t = 0; t < 2; t += 0.05) shifted.add(t, midiToHz((t < 1 ? 60 : 64) + 2), 2);
    expect(shifted.score).toBe(100);
    expect(stars(shifted.score)).toBe(5);
    shifted.reset();
    expect(shifted.score).toBe(0);
  });

  it('is relaxed: close notes get partial credit and singing a little late still counts', () => {
    expect(pitchCredit(1)).toBe(1);
    expect(pitchCredit(-2)).toBe(0.75);
    expect(pitchCredit(3)).toBe(0.35);
    expect(pitchCredit(4)).toBe(0);

    const k = new ScoreKeeper(melody, lines);
    expect(k.add(0.5, midiToHz(62), 0)).toBe(true); // two semitones sharp: partial credit
    expect(k.add(1.2, midiToHz(60), 0)).toBe(true); // still on the previous note, just after it ended
    expect(k.add(1.6, midiToHz(60), 0)).toBe(false); // too late now
  });
});

describe('take alignment', () => {
  // Deterministic noise so the test is stable.
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  /** 20 s at 16 kHz of decaying noise bursts at irregular times (a stand-in for drums). */
  const song = () => {
    const x = new Float32Array(16000 * 20);
    for (let t = 0.1; t < 19.5; t += 0.18 + Math.abs(rand()) * 0.35) {
      const at = Math.round(t * 16000);
      for (let i = 0; i < 1600; i++) x[at + i] = x[at + i]! + rand() * Math.exp(-i / 300);
    }
    return x;
  };

  it('finds how late the song the mic picked up is', () => {
    const ref = song();
    const delay = Math.round(0.25 * 16000);
    const voice = new Float32Array(ref.length);
    for (let i = 0; i < ref.length; i++) voice[i] = 0.3 * (ref[i - delay] ?? 0) + 0.02 * rand();
    const lag = bestLag(onsetEnvelope(ref), onsetEnvelope(voice))!;
    expect(Math.abs(lag.ms - 250)).toBeLessThanOrEqual(5);
    expect(lag.ratio).toBeGreaterThan(1.6);
  });

  it('has no confident answer when nothing leaked', () => {
    const lag = bestLag(onsetEnvelope(song()), onsetEnvelope(song()))!;
    expect(lag.corr < 0.08 || lag.ratio < 1.6).toBe(true);
  });
});

describe('karaoke sections', () => {
  const line = (start: number, end: number) => ({ start, end, words: [{ start, end, text: 'la' }] });

  it('leaves out long instrumental intros and endings only', () => {
    expect(defaultSection([line(35, 40), line(150, 160)], 200)).toEqual({ start: 32, end: 163 });
    expect(defaultSection([line(5, 8), line(190, 195)], 200)).toEqual({ start: 0, end: 200 });
    expect(defaultSection([], 200)).toEqual({ start: 0, end: 200 });
  });

  it('starts or ends at a line, widening the other side when the part would be too short', () => {
    const sec = { start: 32, end: 163 };
    expect(startAtLine(sec, line(60, 64), 200)).toEqual({ start: 59, end: 163 });
    expect(startAtLine(sec, line(170, 175), 200)).toEqual({ start: 169, end: 200 });
    expect(endAtLine(sec, line(90, 95), 200)).toEqual({ start: 32, end: 96.5 });
    expect(endAtLine(sec, line(20, 25), 200)).toEqual({ start: 0, end: 26.5 });
  });
});

describe('studio store', () => {
  async function song(db: Db) {
    const artistId = await upsertArtist(db, 'Sam');
    const al = await upsertAlbum(db, { title: 'Karaoke', albumArtist: 'Sam', addedAt: 1 });
    return insertTrack(db, {
      filePath: 'music/song.mp3',
      fileHash: 'h',
      originalName: 'song.mp3',
      format: 'mp3',
      size: 1,
      duration: 200,
      title: 'Song',
      artistId,
      albumId: al.id,
      addedAt: 1,
      originalTags: {
        title: 'Song',
        artist: 'Sam',
        album: 'Karaoke',
        albumArtist: 'Sam',
        genres: [],
        trackNo: null,
        discNo: null,
        year: null,
        composer: null,
      },
    });
  }

  it('keeps prepared songs and recordings', async () => {
    const db = await testDb();
    const id = await song(db);
    await saveStudioAsset(db, {
      trackId: id,
      model: 'm',
      instrumentalPath: 'studio/1/instrumental.m4a',
      vocalsPath: 'studio/1/vocals.m4a',
      melody: [[0, 1, 60]],
      words: [[0, 0.5, 'hi']],
      size: 1000,
      preparedAt: 5,
    });
    expect((await getStudioAsset(db, id))!.melody).toEqual([[0, 1, 60]]);
    expect((await listStudioAssets(db))[0]).toMatchObject({
      trackId: id,
      title: 'Song',
      artist: 'Sam',
      size: 1000,
    });

    const mix = { music: 1, guide: 0.2, voice: 0.8, echo: 0, reverb: 0.3, key: -2 };
    const rid = await addRecording(db, {
      trackId: id,
      title: 'Song',
      voicePath: 'recordings/v.m4a',
      mixPath: 'recordings/m.m4a',
      createdAt: 10,
      duration: 190,
      songStart: 0,
      latencyMs: 120,
      nudgeMs: 0,
      mix,
      score: 77,
      lineScores: [80, -1],
      onSpeaker: true,
    });
    await updateRecording(db, rid, {
      title: 'Best take',
      nudgeMs: 40,
      mix: { ...mix, reverb: 0.6 },
    });
    const r = (await getRecording(db, rid))!;
    expect(r).toMatchObject({
      title: 'Best take',
      nudgeMs: 40,
      artist: 'Sam',
      score: 77,
      lineScores: [80, -1],
      onSpeaker: true,
    });
    expect(r.mix.reverb).toBe(0.6);
    expect((await listRecordings(db)).map((x) => x.id)).toEqual([rid]);

    // Deleting the song keeps the recording (without the link).
    await db.run('DELETE FROM tracks WHERE id = ?', [id]);
    expect(await getStudioAsset(db, id)).toBeNull();
    expect((await getRecording(db, rid))!.trackId).toBeNull();
    await deleteStudioAsset(db, id);
  });

  it('keeps a layer with its backing, voices and stretch', async () => {
    const db = await testDb();
    const id = await song(db);
    const mix = { music: 1, guide: 0.3, voice: 0.8, echo: 0, reverb: 0.3, key: 0 };
    const take = {
      trackId: id,
      title: 'Song',
      voicePath: 'recordings/v1.m4a',
      mixPath: 'recordings/m1.m4a',
      createdAt: 10,
      duration: 60,
      songStart: 30,
      latencyMs: 100,
      nudgeMs: 0,
      mix,
      score: null,
      lineScores: null,
      onSpeaker: false,
    };
    const first = (await getRecording(db, await addRecording(db, take)))!;
    // A plain take covers its own stretch.
    expect(first).toMatchObject({ layers: 1, baseId: null, backingPath: null, mixStart: 30 });

    const layerId = await addRecording(db, {
      ...take,
      voicePath: 'recordings/v2.m4a',
      songStart: 50,
      baseId: first.id,
      backingPath: 'recordings/b2.m4a',
      layers: 2,
      guideBaked: false,
      mixStart: 30,
      mixEnd: 95,
    });
    expect(await getRecording(db, layerId)).toMatchObject({
      baseId: first.id,
      backingPath: 'recordings/b2.m4a',
      layers: 2,
      guideBaked: false,
      mixStart: 30,
      mixEnd: 95,
    });
    // Deleting the take under it keeps the layer (it has its own backing).
    await db.run('DELETE FROM recordings WHERE id = ?', [first.id]);
    expect((await getRecording(db, layerId))!.baseId).toBeNull();
  });
});

describe('vocal layering', () => {
  const rec = (o: Partial<Recording>): Recording => ({
    id: 1,
    trackId: 1,
    title: 'Song',
    voicePath: 'recordings/v.m4a',
    mixPath: 'recordings/m.m4a',
    createdAt: 0,
    duration: 60,
    songStart: 30,
    latencyMs: 0,
    nudgeMs: 0,
    mix: { music: 1, guide: 0.4, voice: 0.8, echo: 0, reverb: 0.3, key: 0 },
    score: null,
    lineScores: null,
    onSpeaker: false,
    artist: null,
    artwork: null,
    ownArtwork: null,
    baseId: null,
    backingPath: null,
    layers: 1,
    guideBaked: false,
    mixStart: 30,
    mixEnd: null,
    ...o,
  });

  it('leaves the guide out of a backing in the original key, so it can still be adjusted', () => {
    expect(backingMix(rec({}))).toEqual({
      mix: { music: 1, guide: 0, voice: 0.8, echo: 0, reverb: 0.3, key: 0 },
      guideBaked: false,
    });
  });

  it('bakes the guide into a backing in another key (the live engine would shift it twice)', () => {
    const shifted = rec({ mix: { music: 1, guide: 0.4, voice: 0.8, echo: 0, reverb: 0.3, key: -2 } });
    expect(backingMix(shifted)).toEqual({ mix: shifted.mix, guideBaked: true });
    // A layer over it: its backing is already shifted, and the guide stays baked in.
    const layer = rec({
      mix: { ...shifted.mix, key: -2, guide: 0 },
      backingPath: 'recordings/b.m4a',
      guideBaked: true,
    });
    expect(backingMix(layer)).toEqual({ mix: { ...layer.mix, key: 0, guide: 0 }, guideBaked: true });
    expect(layerMix(layer.mix, true)).toMatchObject({ key: 0, guide: 0 });
    expect(layerMix({ ...layer.mix, guide: 0.5 }, false)).toMatchObject({ key: 0, guide: 0.5 });
  });

  it('mixes a layer over both takes, so neither is cut off', () => {
    const base = rec({ mixStart: 30, duration: 60 });
    // A chorus harmony inside the first take: the whole first take stays.
    expect(layerSpan(base, 50, 20)).toEqual([30, 90]);
    // A take that runs on past the first one.
    expect(layerSpan(base, 70, 60)).toEqual([30, 131.5]);
    expect(layerSpan(rec({ mixStart: 30, mixEnd: 95 }), 10, 5)).toEqual([10, 95]);
  });

  it('records a new voice only within the take it is sung over', () => {
    const take = takeSpan(rec({ mixStart: 30, duration: 60 }));
    expect(take).toEqual({ start: 30, end: 90 });
    expect(takeSpan(rec({ mixStart: 30, mixEnd: 95 }))).toEqual({ start: 30, end: 95 });
    // A line-based section is cut to the take; one entirely outside it becomes the whole take.
    expect(clampSection({ start: 20, end: 60 }, take)).toEqual({ start: 30, end: 60 });
    expect(clampSection({ start: 100, end: 140 }, take)).toEqual(take);
    const line = (start: number, end: number) => ({ start, end, words: [] });
    expect(linesWithin([line(10, 14), line(31, 35), line(85, 90.5), line(88, 93)], take)).toEqual([
      line(31, 35),
      line(85, 90.5),
    ]);
  });
});

it('converts Hz to MIDI', () => {
  expect(hzToMidi(440)).toBeCloseTo(69);
});
