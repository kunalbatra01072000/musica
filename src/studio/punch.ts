import type { Clip, RemixPlan } from '../remix/plan';

/**
 * Punch-in: one line of a saved take sung again, spliced into the take's voice with short
 * crossfades. The splice is played by the remix renderer (a plan of clips), so it needs no new
 * native code: the result is a new voice file, mixed with the song like any take.
 */

/** Crossfade at each end of the new line (s). */
export const PUNCH_FADE = 0.08;
/** The stretch replaced starts this long before the line and ends this long after it (s). */
export const PUNCH_BEFORE = 0.25;
export const PUNCH_AFTER = 0.45;
/** Backing heard before the line when re-singing it (s). */
export const PUNCH_PREROLL = 3;

export interface PunchVoice {
  /** Library-relative (or absolute) path of the voice file. */
  path: string;
  /** Song position the file starts at (s). */
  songStart: number;
  /** Delay to remove (ms): latency, plus the user's timing tweak for the original. */
  offsetMs: number;
  /** Length of the file (s). */
  duration: number;
}

/** The song stretch a re-sung line replaces. */
export const punchRegion = (line: { start: number; end: number }): [number, number] => [
  Math.max(0, line.start - PUNCH_BEFORE),
  line.end + PUNCH_AFTER,
];

/** The section recorded to re-sing a line: a few seconds of backing first, a little after it. */
export const punchSection = (line: { start: number; end: number }, duration: number) => ({
  start: Math.max(0, line.start - PUNCH_PREROLL),
  end: Math.min(duration || Infinity, line.end + 1.2),
});

const clip = (path: string, from: number, to: number, at: number, vol: [number, number][]): Clip => ({
  song: 0,
  part: 'vocals',
  path,
  from,
  to,
  at,
  rate: [[from, 1]],
  gain: 1,
  vol,
  hp: [[0, 20]],
  lp: [[0, 20000]],
  bass: [[0, 0]],
  echo: [[0, 0]],
  echoDelay: 0.375,
});

/**
 * The plan that splices `punch` into `original` over the song stretch [a, b]. The result is on
 * the original's timeline (same start, same delay to remove), so the recording keeps its
 * song start, latency and timing tweak. Null when the stretch isn't inside the original take or
 * the new take doesn't cover it.
 */
export function punchPlan(original: PunchVoice, punch: PunchVoice, [a0, b0]: [number, number]): RemixPlan | null {
  const o = original.offsetMs / 1000;
  const p = punch.offsetMs / 1000;
  const f = PUNCH_FADE / 2;
  // The margins around the line may be trimmed to what the new take covers (it can start a moment
  // late or stop a moment early), but never the line itself.
  const a = Math.max(a0, punch.songStart - p + f + 0.001);
  const b = Math.min(b0, punch.songStart + punch.duration - p - f - 0.001);
  if (a > a0 + PUNCH_BEFORE || b < b0 - PUNCH_AFTER) return null;
  // Song time s is at t = s - songStart + offset in a voice file.
  const tA = a - original.songStart + o;
  const tB = b - original.songStart + o;
  const uA = a - punch.songStart + p;
  const uB = b - punch.songStart + p;
  if (tA - f < 0 || tB <= tA || uA - f < 0 || uB + f > punch.duration) return null;
  const end = original.duration;
  if (tA + f >= end) return null;
  const clips: Clip[] = [
    clip(original.path, 0, tA + f, 0, [
      [0, 1],
      [tA - f, 1],
      [tA + f, 0],
    ]),
    clip(punch.path, uA - f, uB + f, tA - f, [
      [tA - f, 0],
      [tA + f, 1],
      [tB - f, 1],
      [tB + f, 0],
    ]),
  ];
  if (tB - f < end)
    clips.push(
      clip(original.path, tB - f, end, tB - f, [
        [tB - f, 0],
        [tB + f, 1],
        [end, 1],
      ]),
    );
  return {
    version: 1,
    kind: 'mix',
    seed: 0,
    duration: Math.max(end, tB + f),
    order: [],
    clips,
    fx: [],
    chapters: [],
  };
}
