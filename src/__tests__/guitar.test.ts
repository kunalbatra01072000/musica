import {
  chordName,
  chordsOnBeats,
  chordUsage,
  CLASSES,
  flatKey,
  keyPrior,
  makeChord,
  NO_CHORD,
  shapeName,
  spanAt,
  templateProbs,
  transpose,
  viterbi,
} from '../guitar/chords';
import { barGrid, chordPro, chordsOverLine } from '../guitar/sheet';
import { baseFret, capoChoices, shapeFor, shapeWithCapo } from '../guitar/shapes';
import { accentProfile, patternForTempo, PATTERNS, suggestStrum } from '../guitar/strum';
import type { KaraokeLine } from '../studio/melody';

const C = makeChord(0, false);
const G = makeChord(7, false);
const Am = makeChord(9, true);
const F = makeChord(5, false);

/** Per-frame probabilities that favour `chord` (with some noise on the others). */
function probsFor(seq: number[], sure = 0.6): Float32Array {
  const p = new Float32Array(seq.length * CLASSES).fill((1 - sure) / (CLASSES - 1));
  seq.forEach((c, f) => (p[f * CLASSES + (c < 0 ? 24 : c)] = sure));
  return p;
}

describe('chord names', () => {
  it('names chords with sharps or flats by key, and transposes', () => {
    expect(chordName(makeChord(1, true))).toBe('C#m');
    expect(chordName(makeChord(10, false), true)).toBe('Bb');
    expect(chordName(NO_CHORD)).toBe('N.C.');
    expect(flatKey(5, false)).toBe(true);
    expect(flatKey(7, true)).toBe(true); // G minor = Bb major
    expect(flatKey(4, false)).toBe(false);
    expect(transpose(Am, 3)).toBe(makeChord(0, true));
    expect(transpose(G, -8)).toBe(makeChord(11, false));
    expect(transpose(NO_CHORD, 2)).toBe(NO_CHORD);
  });

  it('spells shapes the way guitar charts do', () => {
    expect([10, 3, 8, 6, 1].map((r) => shapeName(makeChord(r, false)))).toEqual([
      'Bb',
      'Eb',
      'Ab',
      'F#',
      'C#',
    ]);
    expect([10, 8, 1].map((r) => shapeName(makeChord(r, true)))).toEqual(['Bbm', 'G#m', 'C#m']);
  });
});

describe('chord decoding', () => {
  it('smooths flickers and snaps changes to beats', () => {
    const hop = 0.1;
    // 2 s of C with a one-frame G blip, then 2 s of G.
    const seq = [...Array(20).fill(C), ...Array(20).fill(G)];
    seq[7] = Am;
    const path = viterbi(probsFor(seq), seq.length);
    expect(path[7]).toBe(C);
    // Beats every 0.5 s; the change at 2.0 s stays on the beat.
    const spans = chordsOnBeats(path, hop, [0.5, 1, 1.5, 2, 2.5, 3, 3.5], 4);
    expect(spans).toEqual([
      { start: 0, end: 2, chord: C },
      { start: 2, end: 4, chord: G },
    ]);
    expect(spanAt(spans, 2.1)).toBe(1);
    expect(spanAt(spans, 5)).toBe(-1);
    expect(chordUsage(spans)).toEqual([
      { chord: C, seconds: 2 },
      { chord: G, seconds: 2 },
    ]);
  });

  it('a clear key nudges an unsure frame toward its chords', () => {
    const p = new Float32Array(CLASSES).fill(0.01);
    p[makeChord(1, false)] = 0.3; // C# (outside C major)
    p[Am] = 0.25;
    expect(viterbi(p, 1, keyPrior(0, false, 0.5))[0]).toBe(Am);
    expect(viterbi(p, 1, keyPrior(0, false, 0.05))[0]).toBe(makeChord(1, false));
  });

  it('without a beat grid, drops chords shorter than half a second', () => {
    const seq = [...Array(10).fill(C), ...Array(3).fill(F), ...Array(10).fill(G)];
    const spans = chordsOnBeats(seq, 0.1, [], 2.3);
    expect(spans.map((s) => s.chord)).toEqual([C, G]);
  });

  it('finds chords from chroma without the model (basic chords)', () => {
    const frames = 4;
    const chroma = new Float32Array(frames * 12);
    for (let f = 0; f < 2; f++) [0, 4, 7].forEach((k) => (chroma[f * 12 + k] = 1));
    for (let f = 2; f < 4; f++) [9, 0, 4].forEach((k) => (chroma[f * 12 + k] = 1));
    const path = viterbi(templateProbs(chroma, frames), frames, undefined, 0.5);
    expect(path).toEqual([C, C, Am, Am]);
  });
});

describe('shapes and capo', () => {
  it('gives open shapes, the small F, and barres for the rest', () => {
    expect(shapeFor(G).frets).toEqual([3, 2, 0, 0, 0, 3]);
    expect(shapeFor(F).difficulty).toBe(2);
    expect(shapeFor(makeChord(11, true))).toMatchObject({ frets: [-1, 2, 4, 4, 3, 2], difficulty: 4 });
    expect(shapeFor(makeChord(6, true)).frets).toEqual([2, 4, 4, 2, 2, 2]);
    expect(shapeFor(makeChord(11, false)).frets).toEqual([-1, 2, 4, 4, 4, 2]);
    expect(baseFret(shapeFor(makeChord(1, false)))).toBe(4);
    expect(baseFret(shapeFor(C))).toBe(1);
  });

  it('puts the capo where the song needs no barre chords', () => {
    const song = (roots: [number, boolean][]) => roots.map(([r, m]) => ({ chord: makeChord(r, m), seconds: 10 }));
    // A E F#m D: capo 2 and G D Em C shapes.
    const a = capoChoices(song([[9, false], [4, false], [6, true], [2, false]]))[0]!;
    expect(a.capo).toBe(2);
    expect(a.shapes.map((s) => chordName(s.chord))).toEqual(['G', 'D', 'Em', 'C']);
    expect(a.barreShare).toBe(0);
    // Bb F Gm Eb: capo 3.
    expect(capoChoices(song([[10, false], [5, false], [7, true], [3, false]]))[0]!.capo).toBe(3);
    // Already easy: no capo.
    expect(capoChoices(song([[7, false], [2, false], [4, true], [0, false]]))[0]!.capo).toBe(0);
    // Raising the song's pitch by 2 (G D Em C → A B F#m D) moves the capo to 2 again.
    const up = [G, makeChord(2, false), makeChord(4, true), C].map((c) => ({ chord: transpose(c, 2), seconds: 10 }));
    expect(capoChoices(up)[0]!.capo).toBe(2);
    expect(chordName(shapeWithCapo(makeChord(9, false), 2).chord)).toBe('G');
  });
});

describe('strumming', () => {
  const bars = Array.from({ length: 9 }, (_, i) => i * 2);
  const fps = 50;
  const envelope = (slots: number[]) => {
    const e = new Float32Array(bars[bars.length - 1]! * fps + fps);
    for (const b of bars.slice(0, -1))
      slots.forEach((v, k) => (e[Math.round((b + (k * 2) / 8) * fps)] = v));
    return e;
  };

  it('matches the accents to a pattern, with confidence', () => {
    const prof = accentProfile(envelope([1, 0, 1, 0.7, 0, 0.7, 1, 0.7]), fps, bars)!;
    const s = suggestStrum(prof, 100, true);
    expect(s).toMatchObject({ fromSong: true, confidence: 'high' });
    expect(s.pattern.id).toBe('folk');
  });

  it('falls back to a pattern for the tempo when the accents are flat or missing', () => {
    expect(suggestStrum(accentProfile(envelope(Array(8).fill(1)), fps, bars), 100, true)).toMatchObject({
      confidence: 'low',
      fromSong: false,
    });
    expect(suggestStrum(null, 150, false).pattern.id).toBe('quarters');
    expect(patternForTempo(60).id).toBe('eighths');
    expect(PATTERNS.every((p) => p.slots.length === 8)).toBe(true);
    expect(accentProfile(new Float32Array(10), fps, [0, 2])).toBeNull();
  });
});

describe('chord sheet', () => {
  const w = (start: number, end: number, text: string) => ({ start, end, text });
  const line: KaraokeLine = { start: 4, end: 8, words: [w(4, 5, 'Hello'), w(5.1, 6, 'my'), w(6.2, 8, 'friend')] };
  const spans = [
    { start: 0, end: 6, chord: C },
    { start: 6, end: 10, chord: G },
  ];

  it('puts chords on the words they start on', () => {
    expect(chordsOverLine(line, spans).map((x) => x.chord)).toEqual([C, null, G]);
  });

  it('lays chords out per beat in bars', () => {
    const beats = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    expect(barGrid(spans, [0, 4, 8], beats)).toEqual([
      [C, null, null, null],
      [null, null, G, null],
      [null, null],
    ]);
  });

  it('writes ChordPro with the capo shapes', () => {
    const beats = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    // Sounding A and E with capo 2: played as G and D shapes.
    const s = chordPro(
      [
        { start: 0, end: 6, chord: makeChord(9, false) },
        { start: 6, end: 10, chord: makeChord(4, false) },
      ],
      [line],
      [0, 4, 8],
      beats,
      { title: 'Song', artist: 'Sam', semitones: 0, capo: 2, flats: false, strum: 'D - D U - U D U' },
    );
    expect(s).toContain('{title: Song}');
    expect(s).toContain('{capo: 2}');
    expect(s).toContain('{comment: Strum D - D U - U D U}');
    expect(s).toContain('[G]Hello my [D]friend');
    expect(s).toContain('| G |\n[G]Hello');
    // After the last line: its bar, with the chord carried on.
    expect(s).toContain('| / |');
  });
});
