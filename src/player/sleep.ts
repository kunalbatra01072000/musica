import { create } from 'zustand';

import { pause, setSleepGain } from './engine';
import { usePlayer } from './store';

/** How the sleep timer ends: after some minutes, or after the playing song (or N songs). */
export type SleepMode = { kind: 'minutes'; minutes: number } | { kind: 'songs'; songs: number };

interface SleepState {
  mode: SleepMode | null;
  /** When a minutes timer ends (ms since epoch). */
  endsAt: number | null;
  /** Songs still to finish (the playing one counts) for a songs timer. */
  songsLeft: number;
}

export const useSleep = create<SleepState>(() => ({ mode: null, endsAt: null, songsLeft: 0 }));

/** The last seconds fade out. */
export const FADE_SECONDS = 10;

/** Volume 0–1 for the time left in the timer; 1 until the fade starts. */
export function fadeGain(secondsLeft: number, fade = FADE_SECONDS): number {
  if (secondsLeft >= fade) return 1;
  if (secondsLeft <= 0) return 0;
  return secondsLeft / fade;
}

/** Seconds left for a songs timer: the rest of the playing song plus the whole of the ones after. */
export function songsSecondsLeft(
  position: number,
  duration: number,
  nextDurations: number[],
  songsLeft: number,
): number {
  const rest = Math.max(0, duration - position);
  return rest + nextDurations.slice(0, Math.max(0, songsLeft - 1)).reduce((a, b) => a + b, 0);
}

/** "Sleep in 12:04" / "Sleep after this song" / "Sleep after 3 songs". */
export function sleepLabel(s: SleepState, now = Date.now()): string | null {
  if (!s.mode) return null;
  if (s.mode.kind === 'songs')
    return s.songsLeft <= 1 ? 'Stops after this song' : `Stops after ${s.songsLeft} songs`;
  const left = Math.max(0, Math.round(((s.endsAt ?? now) - now) / 1000));
  const m = Math.floor(left / 60);
  const sec = String(left % 60).padStart(2, '0');
  return `Stops in ${m}:${sec}`;
}

let timer: ReturnType<typeof setInterval> | null = null;
let unsub: (() => void) | null = null;

function stopWatching() {
  if (timer) clearInterval(timer);
  timer = null;
  unsub?.();
  unsub = null;
}

/** Turns the timer off and puts the volume back. */
export function cancelSleep(): void {
  stopWatching();
  useSleep.setState({ mode: null, endsAt: null, songsLeft: 0 });
  setSleepGain(1);
}

async function finish() {
  stopWatching();
  useSleep.setState({ mode: null, endsAt: null, songsLeft: 0 });
  // Full volume again for whenever playback starts next (after the pause has taken effect).
  setTimeout(() => setSleepGain(1), 300);
  await pause();
}

function secondsLeft(): number {
  const s = useSleep.getState();
  if (!s.mode) return Infinity;
  if (s.mode.kind === 'minutes') return ((s.endsAt ?? 0) - Date.now()) / 1000;
  const p = usePlayer.getState();
  const next = p.queue.slice(p.index + 1).map((t) => t.duration);
  return songsSecondsLeft(
    p.position,
    p.duration || p.queue[p.index]?.duration || 0,
    next,
    s.songsLeft,
  );
}

function tick() {
  const left = secondsLeft();
  if (left <= 0) {
    void finish();
    return;
  }
  setSleepGain(fadeGain(left));
}

/** Starts (or replaces) the sleep timer. */
export function startSleep(mode: SleepMode): void {
  stopWatching();
  setSleepGain(1);
  if (mode.kind === 'minutes')
    useSleep.setState({ mode, endsAt: Date.now() + mode.minutes * 60_000, songsLeft: 0 });
  else useSleep.setState({ mode, endsAt: null, songsLeft: Math.max(1, mode.songs) });
  let index = usePlayer.getState().index;
  let queueLen = usePlayer.getState().queue.length;
  unsub = usePlayer.subscribe((p) => {
    const s = useSleep.getState();
    if (s.mode?.kind === 'songs' && p.index !== index && p.queue.length === queueLen) {
      // Moved on to another song: one fewer to go (a skip counts too).
      const left = s.songsLeft - Math.max(1, Math.abs(p.index - index));
      if (left <= 0) {
        index = p.index;
        void finish();
        return;
      }
      useSleep.setState({ songsLeft: left });
    }
    index = p.index;
    queueLen = p.queue.length;
  });
  timer = setInterval(tick, 500);
}
