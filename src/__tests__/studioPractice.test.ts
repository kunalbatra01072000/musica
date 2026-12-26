import { etaSeconds, fmtDownloaded, fmtEta } from '../studio/eta';
import { ScoreKeeper } from '../studio/scoring';
import { preparable } from '../studio/queue';
import type { KaraokeLine } from '../studio/melody';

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
