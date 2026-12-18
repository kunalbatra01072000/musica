import { activeLineIndex, parseLyrics } from '../lyrics/lrc';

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
