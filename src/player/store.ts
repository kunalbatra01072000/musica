import { create } from 'zustand';

import type { TrackRow } from '../db/repos/library';
import type { Chapter } from '../tags/chapters';

export type RepeatMode = 'off' | 'all' | 'one';

export interface PlayerState {
  queue: TrackRow[];
  /** Queue order before shuffle was enabled. */
  original: TrackRow[] | null;
  index: number;
  playing: boolean;
  buffering: boolean;
  position: number;
  duration: number;
  shuffle: boolean;
  repeat: RepeatMode;
  /** Name of the source (album, playlist…) for the "Playing from" label. */
  context: string | null;
  /** Playback speed for long-form (audiobook) tracks; music always plays at 1×. */
  rate: number;
  /** Crossfade length in seconds (0 = off). */
  crossfade: number;
  /** "Shuffle" buttons order songs so they flow (uses on-device analysis). */
  smartShuffle: boolean;
  /** When the queue runs out, keep playing songs like the last ones. */
  autoplay: boolean;
  /** Chapters of the current track (long-form only). */
  chapters: Chapter[];
}

export const usePlayer = create<PlayerState>(() => ({
  queue: [],
  original: null,
  index: 0,
  playing: false,
  buffering: false,
  position: 0,
  duration: 0,
  shuffle: false,
  repeat: 'off',
  context: null,
  rate: 1,
  crossfade: 0,
  smartShuffle: true,
  autoplay: true,
  chapters: [],
}));

export const currentTrack = (s: PlayerState): TrackRow | undefined => s.queue[s.index];
export const useCurrentTrack = () => usePlayer(currentTrack);

export type PlayerPanel = 'art' | 'lyrics' | 'queue';

/** Requests to open the full player on a panel (the voice assistant's "show lyrics"). */
export const usePlayerOpen = create<{ seq: number; panel: PlayerPanel }>(() => ({
  seq: 0,
  panel: 'art',
}));

export const openPlayer = (panel: PlayerPanel) =>
  usePlayerOpen.setState((s) => ({ seq: s.seq + 1, panel }));
