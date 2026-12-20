import type { MelodyNote, TimedWord } from '../db/repos/studio';
import { romanizeHindi } from '../lyrics/hindi';
import type { LyricLine } from '../lyrics/lrc';

export const hzToMidi = (hz: number) => 69 + 12 * Math.log2(hz / 440);

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};

const round = (t: number) => Math.round(t * 100) / 100;

/**
 * Turns a pitch track of the singer (Hz every `hop` seconds, 0 = silent) into notes:
 * steady stretches of pitch become [start, end, midi] — what the notes checker shows.
 */
export function melodyFromPitch(pitch: number[], hop: number): MelodyNote[] {
  const midi = pitch.map((f) => (f > 60 && f < 1200 ? hzToMidi(f) : NaN));
  // Smooth single-frame glitches (octave errors, consonants).
  const smooth = midi.map((m, i) => {
    if (Number.isNaN(m)) return m;
    const win = midi.slice(Math.max(0, i - 2), i + 3).filter((x) => !Number.isNaN(x));
    return win.length >= 3 ? median(win) : m;
  });
  const notes: MelodyNote[] = [];
  let start = -1;
  let frames: number[] = [];
  let gap = 0;
  const close = (endIdx: number) => {
    if (start >= 0 && frames.length) {
      const t0 = start * hop;
      const t1 = endIdx * hop;
      if (t1 - t0 >= 0.12) notes.push([round(t0), round(t1), Math.round(median(frames) * 10) / 10]);
    }
    start = -1;
    frames = [];
    gap = 0;
  };
  for (let i = 0; i < smooth.length; i++) {
    const m = smooth[i]!;
    if (Number.isNaN(m)) {
      if (start >= 0 && ++gap > 3) close(i - gap + 1);
      continue;
    }
    if (start >= 0 && Math.abs(m - median(frames)) > 0.8) close(i - gap);
    if (start < 0) start = i;
    gap = 0;
    frames.push(m);
  }
  close(smooth.length - gap);
  // Join neighbours on the same pitch split by a tiny gap.
  const out: MelodyNote[] = [];
  for (const n of notes) {
    const prev = out[out.length - 1];
    if (prev && n[0] - prev[1] < 0.06 && Math.abs(n[2] - prev[2]) < 0.5) prev[1] = n[1];
    else out.push([...n]);
  }
  return out;
}

// ---------- Karaoke lyrics ----------

export interface KaraokeWord {
  start: number;
  end: number;
  text: string;
}

export interface KaraokeLine {
  start: number;
  end: number;
  words: KaraokeWord[];
}

// Hindi in either script matches (the lyrics may be Devanagari and the heard words Roman).
const norm = (w: string) =>
  romanizeHindi(w, false)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');

/** Similarity of two normalised words (1 = same). */
function similar(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  // Small typo / split tolerance: Whisper often spells words slightly differently.
  const n = Math.max(a.length, b.length);
  let same = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] === b[i]) same++;
  return same / n;
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/**
 * Lines for the karaoke screen with a time for every word:
 * - your lyric lines (synced or plain) keep their text; heard words lend their timing
 *   (sequence alignment), and words in between are spread over the gap;
 * - without lyrics, the heard words become the lines;
 * - without heard words, each synced line is wiped evenly until the next line.
 */
export function karaokeLines(
  lyrics: LyricLine[] | null,
  heard: TimedWord[] | null,
  duration: number,
): KaraokeLine[] {
  const lines = (lyrics ?? []).filter((l) => l.text.trim());
  if (!lines.length) return heard?.length ? linesFromWords(heard) : [];

  const lyricWords: { line: number; text: string; key: string }[] = [];
  lines.forEach((l, i) => {
    for (const w of l.text.split(/\s+/).filter(Boolean))
      lyricWords.push({ line: i, text: w, key: norm(w) });
  });
  const times: ({ start: number; end: number } | null)[] = lyricWords.map(() => null);

  if (heard?.length) {
    // Needleman–Wunsch alignment between the lyric words and the heard words.
    const a = lyricWords;
    const b = heard.map((w) => norm(w[2]));
    const n = a.length;
    const m = b.length;
    const GAP = -0.4;
    const sim = (i: number, j: number) => similar(a[i - 1]!.key, b[j - 1]!);
    const gain = (s: number) => (s >= 0.6 ? s : -0.6);
    const score: Float64Array[] = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
    for (let i = 1; i <= n; i++) score[i]![0] = i * GAP;
    for (let j = 1; j <= m; j++) score[0]![j] = j * GAP;
    for (let i = 1; i <= n; i++) {
      for (let j = 1; j <= m; j++) {
        score[i]![j] = Math.max(
          score[i - 1]![j - 1]! + gain(sim(i, j)),
          score[i - 1]![j]! + GAP,
          score[i]![j - 1]! + GAP,
        );
      }
    }
    let i = n;
    let j = m;
    while (i > 0 && j > 0) {
      const s = sim(i, j);
      if (score[i]![j] === score[i - 1]![j - 1]! + gain(s)) {
        if (s >= 0.6) times[i - 1] = { start: heard[j - 1]![0], end: heard[j - 1]![1] };
        i--;
        j--;
      } else if (score[i]![j] === score[i - 1]![j]! + GAP) i--;
      else j--;
    }
  }

  // Line starts: synced lines have their own; otherwise from their first heard word.
  const synced = lines.some((l) => l.time > 0);
  const lineStart = lines.map((l, li) => {
    if (synced) return l.time;
    const first = lyricWords.findIndex((w, k) => w.line === li && times[k]);
    return first >= 0 ? times[first]!.start : NaN;
  });
  // Lines without a start (no heard words) are spread between their neighbours.
  for (let li = 0; li < lines.length; li++) {
    if (!Number.isNaN(lineStart[li]!)) continue;
    let prev = li - 1;
    while (prev >= 0 && Number.isNaN(lineStart[prev]!)) prev--;
    let next = li + 1;
    while (next < lines.length && Number.isNaN(lineStart[next]!)) next++;
    const t0 = prev >= 0 ? lineStart[prev]! : 0;
    const t1 = next < lines.length ? lineStart[next]! : duration;
    lineStart[li] = t0 + ((t1 - t0) * (li - prev)) / (next - prev);
  }

  const sung = lines.map((l) => /[\p{L}\p{N}]/u.test(l.text));
  const out = lines.map((_, li) => {
    const start = lineStart[li]!;
    const nextStart = li + 1 < lines.length ? lineStart[li + 1]! : duration;
    const idx = lyricWords.map((w, k) => (w.line === li ? k : -1)).filter((k) => k >= 0);
    const matched = idx.filter((k) => times[k]);
    const lastEnd = matched.length ? times[matched[matched.length - 1]!]!.end : start;
    // A line ends with its last heard word, or most of the way to the next line, but no later
    // than its words take to sing (the last line, or one before a solo, mustn't run into the music).
    const singable = Math.max(2, idx.length * 0.7 + 1.5);
    const end = Math.min(
      nextStart,
      Math.max(lastEnd, start + Math.max(0.5, Math.min((nextStart - start) * 0.85, singable))),
    );
    const words: KaraokeWord[] = [];
    let k = 0;
    while (k < idx.length) {
      const t = times[idx[k]!];
      if (t) {
        words.push({
          start: clamp(t.start, start, end),
          end: clamp(t.end, start, end),
          text: lyricWords[idx[k]!]!.text,
        });
        k++;
        continue;
      }
      // Spread unheard words between their neighbours, by length.
      let e = k;
      while (e < idx.length && !times[idx[e]!]) e++;
      const from = words.length ? words[words.length - 1]!.end : start;
      const to = e < idx.length ? clamp(times[idx[e]!]!.start, from, end) : end;
      const run = idx.slice(k, e).map((x) => lyricWords[x]!.text);
      const total = run.reduce((n, w) => n + w.length + 1, 0);
      let at = from;
      for (const w of run) {
        const d = ((to - from) * (w.length + 1)) / total;
        words.push({ start: at, end: at + d, text: w });
        at += d;
      }
      k = e;
    }
    return { start, end, words };
  });
  // Markers like "♪" only time the music between lines: nothing to sing or score.
  return out.filter((_, li) => sung[li]);
}

/** Groups heard words into lines at pauses (or every ~8 words). */
function linesFromWords(words: TimedWord[]): KaraokeLine[] {
  const out: KaraokeLine[] = [];
  let cur: KaraokeWord[] = [];
  const flush = () => {
    if (cur.length) out.push({ start: cur[0]!.start, end: cur[cur.length - 1]!.end, words: cur });
    cur = [];
  };
  for (const [s, e, text] of words) {
    const prev = cur[cur.length - 1];
    if (prev && (s - prev.end > 0.8 || cur.length >= 8)) flush();
    cur.push({ start: s, end: e, text: text.trim() });
  }
  flush();
  return out;
}

/** The line being sung at `t` (the last one started), -1 before the first. */
export function lineAt(lines: KaraokeLine[], t: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid]!.start <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}
