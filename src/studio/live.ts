import { create } from 'zustand';

/** What the karaoke engine reports ~30 times a second (see MusicaStudio onTick). */
export interface LiveState {
  position: number;
  playing: boolean;
  /** Your pitch, Hz (0 = silent). */
  pitch: number;
  level: number;
  /** On pitch right now (null when there's no note to sing). */
  onPitch: boolean | null;
  /** Null until the first note you could sing has gone by (no "0" before you've sung). */
  score: number | null;
}

export const useLive = create<LiveState>(() => ({
  position: 0,
  playing: false,
  pitch: 0,
  level: 0,
  onPitch: null,
  score: null,
}));
