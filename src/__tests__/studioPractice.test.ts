import { etaSeconds, fmtDownloaded, fmtEta } from '../studio/eta';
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
