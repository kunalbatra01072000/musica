import {
  linesFromLyrics,
  linesFromText,
  nudge,
  stamp,
  syncedCount,
  timeTag,
  toLrc,
} from '../lyrics/editor';
import { activeLineIndex, parseLyrics } from '../lyrics/lrc';
import { romanizeHindi } from '../lyrics/hindi';

describe('romanizeHindi', () => {
  it('writes Hindi lyrics the usual Hinglish way', () => {
    expect(romanizeHindi('बेख़याली में भी तेरा ही ख़याल आए')).toBe(
      'Bekhyali mein bhi tera hi khayal aaye',
    );
    expect(romanizeHindi('तुम ही हो, अब तुम ही हो')).toBe('Tum hi ho, ab tum hi ho');
  });

  it('drops the silent inherent a at word ends and between syllables', () => {
    const words = 'समझना धड़कन कमरा दर्द मित्र ज़िंदगी हँसना सनम आदमी';
    expect(romanizeHindi(words)).toBe('Samajhna dhadkan kamra dard mitra zindagi hansna sanam aadmi');
  });

  it('handles nasals, conjuncts and vowel glides', () => {
    expect(romanizeHindi('मैं हैं नहीं आँखें अंबर ज्ञान गई')).toBe('Main hain nahin aankhein ambar gyan gayi');
  });

  it('leaves English (and Hinglish) words alone', () => {
    expect(romanizeHindi('Baby तुम')).toBe('Baby tum');
    expect(romanizeHindi('Hello')).toBe('Hello');
  });
});

describe('parseLyrics', () => {
  it('parses synced LRC with metadata, offsets, multi-tags and word timings', () => {
    const lrc = [
      '\uFEFF[ti:Song]',
      '[ar:Band]',
      '[offset:+500]',
      '[00:12.00]First line',
      '[00:05.50][01:05.50]Chorus <00:05.80>word',
      '[00:20.123]Third',
      '',
    ].join('\r\n');
    const res = parseLyrics(lrc);
    expect(res.synced).toBe(true);
    expect(res.lines.map((l) => l.text)).toEqual(['Chorus word', 'First line', 'Third', 'Chorus word']);
    expect(res.lines[0]!.time).toBeCloseTo(5.0);
    expect(res.lines[2]!.time).toBeCloseTo(19.623);
    expect(res.lines[3]!.time).toBeCloseTo(65.0);
  });

  it('treats plain text as unsynced', () => {
    const res = parseLyrics('Hello\nWorld\n');
    expect(res).toEqual({ synced: false, lines: [], text: 'Hello\nWorld' });
  });
});

describe('activeLineIndex', () => {
  const lines = [0, 5, 10, 20].map((time) => ({ time, text: String(time) }));
  it.each([
    [-1, -1],
    [0, 0],
    [4.9, 0],
    [5, 1],
    [15, 2],
    [100, 3],
  ])('t=%s → %s', (t, idx) => expect(activeLineIndex(lines, t)).toBe(idx));
  it('handles empty', () => expect(activeLineIndex([], 3)).toBe(-1));
});

describe('lyrics editor', () => {
  it('stamps lines in order and round-trips through LRC', () => {
    let lines = linesFromText('  One \n\nTwo\r\n[00:01.00]Three');
    expect(lines.map((l) => l.text)).toEqual(['One', 'Two', 'Three']);
    lines = stamp(lines, 0, 1.234);
    lines = stamp(lines, 1, 0.5); // earlier than line 1: kept after it
    lines = nudge(lines, 0, -0.1);
    expect(lines.map((l) => l.time)).toEqual([1.13, 1.28, null]);
    expect(syncedCount(lines)).toBe(2);

    const lrc = toLrc(lines, { title: 'Song', artist: 'Ana' });
    expect(lrc).toBe('[ti:Song]\n[ar:Ana]\n[by:musica]\n[00:01.13]One\n[00:01.28]Two\n[00:01.28]Three');
    const back = linesFromLyrics(lrc);
    expect(back.map((l) => [l.time, l.text])).toEqual([
      [1.13, 'One'],
      [1.28, 'Two'],
      [1.28, 'Three'],
    ]);
    expect(timeTag(75.5)).toBe('[01:15.50]');
  });

  it('saves plain text when nothing is synced', () => {
    expect(toLrc(linesFromText('a\nb'))).toBe('a\nb');
  });
});
