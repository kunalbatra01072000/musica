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
import { bestLag, onsetEnvelope } from '../studio/align';
import { CHECK_SECONDS, CLICK_TIMES, clickTrackWav, plausibleLatency, routeId } from '../studio/latency';
import { videoLines } from '../studio/lines';
import { alternateVerses, isDuet, partsFor, storedParts, sungBy } from '../studio/parts';
import { PUNCH_FADE, punchPlan, punchRegion, punchSection } from '../studio/punch';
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

describe('punch-in', () => {
  // A take from 20 s of the song, 120 ms late, 60 s long; a line at 40..44 s re-sung from 37 s.
  const original = { path: 'orig.m4a', songStart: 20, offsetMs: 120, duration: 60 };
  const punch = { path: 'new.m4a', songStart: 37, offsetMs: 200, duration: 8.5 };

  it('records a few seconds of backing before the line and replaces just the line', () => {
    expect(punchSection({ start: 40, end: 44 }, 200)).toEqual({ start: 37, end: 45.2 });
    expect(punchSection({ start: 1, end: 3 }, 200).start).toBe(0);
    expect(punchRegion({ start: 40, end: 44 })).toEqual([39.75, 44.45]);
  });

  it('splices the new line in on the original timeline, with crossfades', () => {
    const plan = punchPlan(original, punch, [39.75, 44.45])!;
    const [before, line, after] = plan.clips;
    const f = PUNCH_FADE / 2;
    // Song 39.75 s is 19.87 s into the original (late by 0.12 s) and 2.95 s into the new take.
    const tA = 39.75 - 20 + 0.12;
    const tB = 44.45 - 20 + 0.12;
    expect(before).toMatchObject({ path: 'orig.m4a', from: 0, at: 0 });
    expect(before!.to).toBeCloseTo(tA + f);
    expect(line!.path).toBe('new.m4a');
    expect(line!.from).toBeCloseTo(39.75 - 37 + 0.2 - f);
    expect(line!.to).toBeCloseTo(44.45 - 37 + 0.2 + f);
    expect(line!.at).toBeCloseTo(tA - f);
    expect(after!.from).toBeCloseTo(tB - f);
    expect(after!.at).toBeCloseTo(tB - f);
    expect(after!.to).toBe(60);
    // Played at its own speed, so the clip lasts as long on the timeline as in the file.
    expect(line!.rate).toEqual([[line!.from, 1]]);
    // The old voice fades out exactly as the new one fades in.
    expect(before!.vol.at(-1)).toEqual([tA + f, 0]);
    expect(line!.vol[0]).toEqual([tA - f, 0]);
    expect(line!.vol[1]).toEqual([tA + f, 1]);
    expect(plan.duration).toBe(60);
  });

  it('trims the margins to what a late-starting or short new take covers, not the line', () => {
    // Started 0.1 s late and stopped early: the margins shrink, the line (40..44 s) stays.
    const plan = punchPlan(original, { ...punch, songStart: 39.7, duration: 4.6 }, [39.75, 44.45])!;
    const line = plan.clips[1]!;
    expect(line.from).toBeGreaterThanOrEqual(0);
    expect(line.to).toBeLessThanOrEqual(4.6);
    expect(punchPlan(original, { ...punch, songStart: 40.5, duration: 8 }, [39.75, 44.45])).toBeNull();
  });

  it('refuses a line the take or the new recording does not cover', () => {
    expect(punchPlan(original, punch, [10, 14])).toBeNull();
    expect(punchPlan(original, { ...punch, duration: 5 }, [39.75, 44.45])).toBeNull();
    expect(punchPlan(original, punch, [82, 84])).toBeNull();
    // The last line of a take: nothing of the original after it.
    const plan = punchPlan({ ...original, duration: 24.3 }, punch, [39.75, 44.45])!;
    expect(plan.clips).toHaveLength(2);
    expect(plan.duration).toBeCloseTo(44.45 - 20 + 0.12 + PUNCH_FADE / 2);
  });
});

describe('duet parts', () => {
  const line = (start: number, end: number): KaraokeLine => ({ start, end, words: [] });

  it('alternates verses at the longer pauses', () => {
    const lines = [line(10, 13), line(13.5, 16), line(22, 25), line(25.4, 28), line(35, 38)];
    expect(alternateVerses(lines)).toEqual(['A', 'A', 'B', 'B', 'A']);
    // No pauses to go by: pairs of lines.
    const even = [line(0, 2), line(2.3, 4), line(4.3, 6), line(6.3, 8), line(8.3, 10)];
    expect(alternateVerses(even)).toEqual(['A', 'A', 'B', 'B', 'A']);
  });

  it('keeps parts by line start, so they survive re-timed words', () => {
    const lines = [line(10.04, 13), line(13.5, 16), line(22, 25)];
    const stored = storedParts(lines, ['A', 'both', 'B']);
    expect(stored).toEqual({ '10.0': 'A', '22.0': 'B' });
    expect(partsFor([line(10.02, 12), line(13.5, 16), line(22.01, 24)], stored)).toEqual([
      'A',
      'both',
      'B',
    ]);
    expect(partsFor(lines, null)).toEqual(['both', 'both', 'both']);
    expect(isDuet(['A', 'both'])).toBe(false);
    expect(isDuet(['A', 'B'])).toBe(true);
  });

  it('scores only your part', () => {
    expect(sungBy('B', 'A')).toBe(false);
    expect(sungBy('both', 'A')).toBe(true);
    expect(sungBy('B', null)).toBe(true);
    const lines = [line(5, 8), line(10, 13)];
    const k = new ScoreKeeper([[5, 8, 60], [10, 13, 64]], lines);
    k.only([true, false]);
    for (let t = 5; t < 13; t += 0.05) k.add(t, midiToHz(t < 9 ? 60 : 50), 0);
    expect(k.lineScores()).toEqual([100, null]);
    expect(k.score).toBe(100);
  });
});

describe('latency check', () => {
  it('keeps one timing per output, Bluetooth devices by name', () => {
    expect(routeId({ headphones: false, bluetooth: false })).toEqual({
      key: 'speaker',
      label: 'Phone speaker',
    });
    expect(routeId({ headphones: true, bluetooth: false }).key).toBe('wired');
    expect(routeId({ headphones: false, bluetooth: true }, ' AirPods Pro ')).toEqual({
      key: 'bluetooth:airpods pro',
      label: 'AirPods Pro',
    });
    expect(routeId({ headphones: false, bluetooth: true }, null).key).toBe('bluetooth');
    expect(plausibleLatency(240)).toBe(true);
    expect(plausibleLatency(-40)).toBe(false);
    expect(plausibleLatency(900)).toBe(false);
    expect(plausibleLatency(null)).toBe(false);
  });

  it('writes a valid WAV with a click at each beat', () => {
    const wav = clickTrackWav(2, [0.5, 1.5], 8000);
    const v = new DataView(wav.buffer);
    const str = (o: number) => String.fromCharCode(...wav.subarray(o, o + 4));
    expect([str(0), str(8), str(12), str(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data']);
    expect(v.getUint32(24, true)).toBe(8000);
    expect(v.getUint32(40, true)).toBe(2 * 8000 * 2);
    const sample = (t: number) => Math.abs(v.getInt16(44 + Math.round(t * 8000) * 2 + 2, true));
    expect(sample(0.5)).toBeGreaterThan(1000);
    expect(sample(1.0)).toBe(0);
  });

  it('finds how late the clicks come back through the mic', () => {
    // The clicks at 16 kHz (what the aligner decodes to), heard 180 ms late, quieter, with noise.
    const rate = 16000;
    const wav = clickTrackWav(CHECK_SECONDS, CLICK_TIMES, rate);
    const n = (wav.length - 44) / 2;
    const v = new DataView(wav.buffer);
    const ref = new Float32Array(n);
    for (let i = 0; i < n; i++) ref[i] = v.getInt16(44 + i * 2, true) / 32768;
    const delay = Math.round(0.18 * rate);
    let seed = 7;
    const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.02;
    const heard = new Float32Array(n);
    for (let i = 0; i < n; i++) heard[i] = (i >= delay ? 0.3 * ref[i - delay]! : 0) + noise();
    const lag = bestLag(onsetEnvelope(ref), onsetEnvelope(heard))!;
    expect(Math.abs(lag.ms - 180)).toBeLessThanOrEqual(10);
    // The same bar measureTakeDelay sets for trusting a result.
    expect(lag.corr).toBeGreaterThanOrEqual(0.08);
    expect(lag.ratio).toBeGreaterThanOrEqual(1.6);
  });
});

describe('lyric video', () => {
  it('puts the lines the take covers on the video clock', () => {
    const w = (start: number, end: number, text: string) => ({ start, end, text });
    const lines: KaraokeLine[] = [
      { start: 5, end: 8, words: [w(5, 6, 'before')] },
      { start: 29, end: 32, words: [w(29, 30.5, 'starts'), w(30.5, 32, 'early')] },
      { start: 40, end: 44, words: [w(40, 41, 'in'), w(41.2, 44, 'take')] },
      { start: 50, end: 52, words: [] },
      { start: 95, end: 99, words: [w(95, 96, 'after')] },
    ];
    // A mix from 30 s of the song, 60 s long.
    expect(videoLines(lines, 30, 60)).toEqual([
      { start: -1, end: 2, words: [[-1, 0.5, 'starts'], [0.5, 2, 'early']] },
      { start: 10, end: 14, words: [[10, 11, 'in'], [11.2, 14, 'take']] },
    ]);
  });
});
