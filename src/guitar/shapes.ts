import { type ChordId, chordRoot, isMinor, transpose } from './chords';

/**
 * Guitar chord shapes (standard tuning). Strings low E → high e; -1 muted, 0 open, else the fret.
 * Beginners get open shapes; chords without one get a barre (E or A shape). The capo turns the
 * song's chords into shapes that are easier to play.
 */
export interface Shape {
  /** The chord the fingers make (before the capo): its name is what to play. */
  chord: ChordId;
  frets: number[];
  /** Finger per string (1 index … 4 little, 0 none). */
  fingers: number[];
  /** One finger across strings `from`..`to` (indexes) at `fret`. */
  barre?: { fret: number; from: number; to: number };
  /** 1 easy open chord, 2 small barre (F), 4 full barre. */
  difficulty: number;
}

const OPEN: Record<string, Omit<Shape, 'chord'>> = {
  C: { frets: [-1, 3, 2, 0, 1, 0], fingers: [0, 3, 2, 0, 1, 0], difficulty: 1 },
  A: { frets: [-1, 0, 2, 2, 2, 0], fingers: [0, 0, 1, 2, 3, 0], difficulty: 1 },
  G: { frets: [3, 2, 0, 0, 0, 3], fingers: [2, 1, 0, 0, 0, 3], difficulty: 1 },
  E: { frets: [0, 2, 2, 1, 0, 0], fingers: [0, 2, 3, 1, 0, 0], difficulty: 1 },
  D: { frets: [-1, -1, 0, 2, 3, 2], fingers: [0, 0, 0, 1, 3, 2], difficulty: 1 },
  Am: { frets: [-1, 0, 2, 2, 1, 0], fingers: [0, 0, 2, 3, 1, 0], difficulty: 1 },
  Em: { frets: [0, 2, 2, 0, 0, 0], fingers: [0, 2, 3, 0, 0, 0], difficulty: 1 },
  Dm: { frets: [-1, -1, 0, 2, 3, 1], fingers: [0, 0, 0, 2, 3, 1], difficulty: 1 },
  // A small barre on the top two strings: the usual first F.
  F: {
    frets: [-1, -1, 3, 2, 1, 1],
    fingers: [0, 0, 3, 2, 1, 1],
    barre: { fret: 1, from: 4, to: 5 },
    difficulty: 2,
  },
};

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const openKey = (c: ChordId) => NAMES[chordRoot(c)]! + (isMinor(c) ? 'm' : '');

/** E-shape (root on the low E string) or A-shape (root on the A string) barre at `fret`. */
function barre(c: ChordId): Shape {
  const minor = isMinor(c);
  const eFret = (chordRoot(c) - 4 + 12) % 12 || 12;
  const aFret = (chordRoot(c) - 9 + 12) % 12 || 12;
  if (eFret <= aFret) {
    const f = eFret;
    return {
      chord: c,
      frets: minor ? [f, f + 2, f + 2, f, f, f] : [f, f + 2, f + 2, f + 1, f, f],
      fingers: minor ? [1, 3, 4, 1, 1, 1] : [1, 3, 4, 2, 1, 1],
      barre: { fret: f, from: 0, to: 5 },
      difficulty: 4,
    };
  }
  const f = aFret;
  return {
    chord: c,
    frets: minor ? [-1, f, f + 2, f + 2, f + 1, f] : [-1, f, f + 2, f + 2, f + 2, f],
    fingers: minor ? [0, 1, 3, 4, 2, 1] : [0, 1, 2, 3, 4, 1],
    barre: { fret: f, from: 1, to: 5 },
    difficulty: 4,
  };
}

/** The easiest shape for a chord: open where there is one, else a barre. */
export function shapeFor(c: ChordId): Shape {
  const open = OPEN[openKey(c)];
  return open ? { chord: c, ...open } : barre(c);
}

export interface CapoChoice {
  capo: number;
  /** Time-weighted difficulty of the shapes (1 = all easy open chords). */
  cost: number;
  /** Shapes played in this song with this capo, most played first. */
  shapes: Shape[];
  /** Share of playing time on barre chords (0..1). */
  barreShare: number;
}

/**
 * Capo positions (0..maxCapo) for the chords as they sound (after any pitch change), easiest
 * first: least barre playing, then the lower capo. `usage` is each sounding chord's time.
 */
export function capoChoices(
  usage: { chord: ChordId; seconds: number }[],
  maxCapo = 7,
): CapoChoice[] {
  const total = usage.reduce((s, u) => s + u.seconds, 0) || 1;
  const out: CapoChoice[] = [];
  for (let capo = 0; capo <= maxCapo; capo++) {
    let cost = 0;
    let barreTime = 0;
    const shapes: Shape[] = [];
    for (const u of usage) {
      const s = shapeFor(transpose(u.chord, -capo));
      cost += (u.seconds / total) * s.difficulty;
      if (s.difficulty >= 4) barreTime += u.seconds;
      shapes.push(s);
    }
    out.push({ capo, cost: cost + capo * 0.03, shapes, barreShare: barreTime / total });
  }
  return out.sort((a, b) => a.cost - b.cost || a.capo - b.capo);
}

/** The shape to play for a sounding chord with the capo on `capo`. */
export const shapeWithCapo = (sounding: ChordId, capo: number): Shape =>
  shapeFor(transpose(sounding, -capo));

/** First fret drawn in a diagram (1 for open shapes). */
export function baseFret(s: Shape): number {
  const fretted = s.frets.filter((f) => f > 0);
  const max = Math.max(0, ...fretted);
  return max <= 4 ? 1 : Math.min(...fretted);
}
