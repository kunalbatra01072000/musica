import { create } from 'zustand';

import type { TrackRow } from '../db/repos/library';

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
}));

export const currentTrack = (s: PlayerState): TrackRow | undefined => s.queue[s.index];
export const useCurrentTrack = () => usePlayer(currentTrack);
