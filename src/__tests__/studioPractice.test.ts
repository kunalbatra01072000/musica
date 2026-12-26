import { insertTrack, upsertAlbum, upsertArtist } from '../db/repos/library';
import { addRecording, bestScore } from '../db/repos/studio';
import type { Db } from '../db/types';
import { etaSeconds, fmtDownloaded, fmtEta } from '../studio/eta';
import {
  bestLine,
  lineBand,
  noteName,
  savedLineScores,
  takeReport,
  timingText,
  weakestLines,
} from '../studio/report';
import { DEFAULT_SING_PREFS } from '../studio/model';
import { presetOf, VOCAL_PRESETS, withPreset } from '../studio/presets';
import { testDb } from './fixtures/db';
import { ScoreKeeper } from '../studio/scoring';
import { preparable } from '../studio/queue';
import type { KaraokeLine } from '../studio/melody';
import {
  crossedEnd,
  loopSpan,
  mergeRanges,
  newPractice,
  nextPass,
  practiceGuide,
  rangeLabel,
} from '../studio/practice';

const midiToHz = (m: number) => 440 * 2 ** ((m - 69) / 12);

describe('prep and sing UX', () => {
  it('estimates the time left once there is enough to go on', () => {
    expect(etaSeconds(3000, 0.5)).toBeNull();
    expect(etaSeconds(60_000, 0.05)).toBeNull();
    expect(etaSeconds(60_000, 1)).toBeNull();
    // 25% in a minute: three more minutes at that pace.
    expect(etaSeconds(60_000, 0.25)).toBe(180);
    expect(fmtEta(180)).toBe('about 3 min left');
    expect(fmtEta(30)).toBe('less than a minute left');
    expect(fmtEta(75)).toBe('about 1 min left');
    expect(fmtEta(3 * 3600 + 600)).toBe('about 3 h 10 min left');
    expect(fmtEta(null)).toBeNull();
  });

  it('shows the megabytes downloaded', () => {
    expect(fmtDownloaded(0, 166)).toBe('0 MB of 166 MB');
    expect(fmtDownloaded(0.5, 166)).toBe('83 MB of 166 MB');
    expect(fmtDownloaded(1.2, 166)).toBe('166 MB of 166 MB');
  });

  it('prepares only songs (no recordings, remixes, audiobooks or jingles) with Prepare all', () => {
    const t = { id: 1, longForm: 0, originalName: 'song.mp3', duration: 200 };
    expect(preparable(t)).toBe(true);
    expect(preparable({ ...t, id: -4 })).toBe(false);
    expect(preparable({ ...t, longForm: 1 })).toBe(false);
    expect(preparable({ ...t, originalName: 'remix-abc.m4a' })).toBe(false);
    expect(preparable({ ...t, duration: 8 })).toBe(false);
  });

  it('has no score until the first note to sing has gone by', () => {
    const lines: KaraokeLine[] = [{ start: 5, end: 8, words: [] }];
    const k = new ScoreKeeper([[5, 8, 60]], lines);
    k.add(1, 0, 0);
    expect(k.started).toBe(false);
    k.add(5.1, midiToHz(60), 0);
    expect(k.started).toBe(true);
    expect(k.score).toBe(100);
    k.reset();
    expect(k.started).toBe(false);
  });
});

describe('practice loop', () => {
  const line = (start: number, end: number): KaraokeLine => ({ start, end, words: [] });
  const lines = [line(10, 14), line(15, 19), line(20, 25), line(40, 44)];

  it('loops a line with a little music before and after it', () => {
    const p = newPractice([[1, 1]]);
    expect(loopSpan(p, lines, 60)).toEqual({ start: 13.5, end: 19.8 });
    expect(loopSpan(newPractice([[0, 2]]), lines, 60)).toEqual({ start: 8.5, end: 25.8 });
    // Not past the song's end, nor before its start.
    expect(loopSpan(newPractice([[3, 3]]), lines, 44.2)).toEqual({ start: 38.5, end: 44.2 });
    expect(loopSpan(newPractice([[0, 0]]), [line(0.5, 3)], 60)!.start).toBe(0);
    expect(loopSpan(newPractice([[7, 7]]), lines, 60)).toBeNull();
  });

  it('repeats one loop forever, and moves through several after three passes each', () => {
    let one = newPractice([[1, 1]]);
    for (let i = 0; i < 5; i++) one = nextPass(one);
    expect(one).toMatchObject({ at: 0, pass: 5 });
    let many = newPractice([[0, 0], [3, 3]]);
    many = nextPass(nextPass(many));
    expect(many).toMatchObject({ at: 0, pass: 2 });
    many = nextPass(many);
    expect(many).toMatchObject({ at: 1, pass: 0 });
    many = nextPass(nextPass(nextPass(many)));
    expect(many).toMatchObject({ at: 0, pass: 0 });
  });

  it('fades the guide out over three passes in learn mode', () => {
    const p = newPractice([[0, 0]], true);
    expect(practiceGuide(p, 0.15)).toBe(0.9);
    expect(practiceGuide(nextPass(p), 0.15)).toBe(0.5);
    expect(practiceGuide(nextPass(nextPass(p)), 0.15)).toBe(0.2);
    expect(practiceGuide(nextPass(nextPass(nextPass(p))), 0.15)).toBe(0);
    // Your own level wins when it's higher, and without learn mode it's left alone.
    expect(practiceGuide(nextPass(p), 0.7)).toBe(0.7);
    expect(practiceGuide(newPractice([[0, 0]]), 0.15)).toBe(0.15);
  });

  it('notices the end of the loop once, not after a seek', () => {
    const loop = { start: 13.5, end: 19.8 };
    expect(crossedEnd(19.7, 19.83, loop)).toBe(true);
    expect(crossedEnd(19.83, 19.86, loop)).toBe(false);
    expect(crossedEnd(5, 30, loop)).toBe(false);
  });

  it('joins neighbouring weak lines into one loop', () => {
    expect(mergeRanges([7, 2, 3, 9, 3])).toEqual([[2, 3], [7, 7], [9, 9]]);
    expect(rangeLabel([2, 3])).toBe('Lines 3\u20134');
    expect(rangeLabel([6, 6])).toBe('Line 7');
  });
});

describe('take report', () => {
  it('picks the weakest lines and the best one', () => {
    const lines = [80, null, 40, 55, 90, 59, 20];
    expect(weakestLines(lines)).toEqual([6, 2, 3]);
    expect(weakestLines([70, 90])).toEqual([]);
    expect(bestLine(lines)).toBe(4);
    // One line, or nothing good enough, is no "best line".
    expect(bestLine([95])).toBeNull();
    expect(bestLine([50, 40])).toBeNull();
    expect(lineBand(80)).toBe('good');
    expect(lineBand(60)).toBe('ok');
    expect(lineBand(10)).toBe('weak');
    expect(lineBand(null)).toBe('none');
    expect(savedLineScores([80, -1])).toEqual([80, null]);
  });

  it('names notes and says how the timing was', () => {
    expect(noteName(69)).toBe('A4');
    expect(noteName(60.4)).toBe('C4');
    expect(noteName(61)).toBe('C\u266f4');
    expect(timingText(null)).toBeNull();
    expect(timingText(100)).toBe('On time');
    expect(timingText(-200)).toBe('A little early (0.2 s)');
    expect(timingText(-600)).toBe('Early (0.6 s)');
    expect(timingText(400)).toBe('A little late (0.4 s)');
    expect(timingText(800)).toBe('Late (0.8 s)');
  });

  it('works out on-pitch share, range and timing from a sung take', () => {
    // Two lines: C4 for 5..8 s, E4 for 10..13 s. Sung on pitch, coming in 0.2 s late, with a
    // squeak an octave and a half up that the range leaves out.
    const lines: KaraokeLine[] = [
      { start: 5, end: 8, words: [] },
      { start: 10, end: 13, words: [] },
      { start: 20, end: 23, words: [] },
    ];
    const k = new ScoreKeeper(
      [
        [5, 8, 60],
        [10, 13, 64],
        [20, 23, 67],
      ],
      lines,
    );
    for (let t = 4; t < 24; t += 1 / 30) {
      const note = t >= 5.2 && t < 8 ? 60 : t >= 10.2 && t < 13 ? 64 : t >= 19.8 && t < 23 ? 67 : 0;
      k.add(t, note ? midiToHz(note) : 0, 0);
    }
    k.add(12, midiToHz(82), 0);
    const r = takeReport(k.lineScores(), k.stats());
    expect(r.range).toEqual([60, 67]);
    expect(r.onPitch).toBeGreaterThan(90);
    // Late on two lines, early on one: the middle one counts.
    expect(Math.abs(r.timingMs! - 200)).toBeLessThan(40);
    expect(r.weakest).toEqual([]);
    expect(takeReport([80, 30]).range).toBeNull();
  });

  it('keeps the best score per song (without the recording being looked at)', async () => {
    const db: Db = await testDb();
    const artistId = await upsertArtist(db, 'Sam');
    const al = await upsertAlbum(db, { title: 'K', albumArtist: 'Sam', addedAt: 1 });
    const id = await insertTrack(db, {
      filePath: 'music/s.mp3',
      fileHash: 'h',
      originalName: 's.mp3',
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
        album: 'K',
        albumArtist: 'Sam',
        genres: [],
        trackNo: null,
        discNo: null,
        year: null,
        composer: null,
      },
    });
    expect(await bestScore(db, id)).toBeNull();
    const rec = (score: number | null) =>
      addRecording(db, {
        trackId: id,
        title: 'Song',
        voicePath: 'recordings/v.m4a',
        mixPath: null,
        createdAt: 1,
        duration: 100,
        songStart: 0,
        latencyMs: 0,
        nudgeMs: 0,
        mix: { music: 1, guide: 0, voice: 1, echo: 0, reverb: 0, key: 0 },
        score,
        lineScores: null,
        onSpeaker: false,
      });
    const a = await rec(62);
    const b = await rec(81);
    await rec(null);
    expect(await bestScore(db, id)).toBe(81);
    expect(await bestScore(db, id, b)).toBe(62);
    expect(await bestScore(db, id, a)).toBe(81);
  });
});

describe('vocal presets', () => {
  it('sets echo and reverb only, and is recognised again', () => {
    const mix = { music: 0.9, guide: 0.2, voice: 0.7, echo: 0.33, reverb: 0.44, key: 2 };
    expect(presetOf(mix)).toBeNull();
    const stage = VOCAL_PRESETS.find((p) => p.id === 'stage')!;
    const staged = withPreset(mix, stage);
    expect(staged).toEqual({ ...mix, echo: 0.15, reverb: 0.6 });
    expect(presetOf(staged)?.id).toBe('stage');
    // A slider nudge of a hair still reads as the preset; a real change doesn't.
    expect(presetOf({ ...staged, reverb: 0.61 })?.id).toBe('stage');
    expect(presetOf({ ...staged, reverb: 0.7 })).toBeNull();
  });

  it('starts new singers on the Studio preset, and presets are distinct', () => {
    expect(presetOf(DEFAULT_SING_PREFS)?.id).toBe('studio');
    const keys = VOCAL_PRESETS.map((p) => `${p.echo}/${p.reverb}`);
    expect(new Set(keys).size).toBe(VOCAL_PRESETS.length);
  });
});
