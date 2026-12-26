import { create } from 'zustand';

import { openDb } from '../db/client';
import { getSetting, setSetting } from '../db/repos/settings';

/** One-time hints for gestures that have no button. */
export const TIPS = {
  songSwipe: {
    icon: 'hand-left-outline',
    title: 'Swipe and hold songs',
    text: 'Swipe a song left to play it next, or right to love it. Hold it to select songs, or drag it onto an album or playlist.',
  },
  mic: {
    icon: 'mic-outline',
    title: 'Say what to play',
    text: 'Tap the mic and say “play Kesariya” or “something chill”. Hold it to type instead.',
  },
  player: {
    icon: 'musical-notes-outline',
    title: 'In the player',
    text: 'Swipe the cover to skip, swipe down to close, and hold the heart to rate the song.',
  },
  dragToPlayer: {
    icon: 'albums-outline',
    title: 'Drop on the player',
    text: 'Hold an album or a playlist and drop it on the player to play it next or add it to the queue.',
  },
} as const;

export type TipId = keyof typeof TIPS;

const KEY = 'tips.seen';

interface TipsState {
  loaded: boolean;
  seen: ReadonlySet<TipId>;
}

export const useTips = create<TipsState>(() => ({ loaded: false, seen: new Set() }));

let loading: Promise<void> | null = null;

/** Loads which tips were already seen (once per launch). */
export function loadTips(): Promise<void> {
  loading ??= (async () => {
    const db = await openDb();
    const seen = await getSetting<TipId[]>(db, KEY, []);
    useTips.setState({ loaded: true, seen: new Set(seen) });
  })().catch(() => {
    useTips.setState({ loaded: true });
  });
  return loading;
}

/** Whether a tip should show: loaded, and not seen yet. */
export const tipVisible = (s: TipsState, id: TipId) => s.loaded && !s.seen.has(id);

export function dismissTip(id: TipId): void {
  const seen = new Set(useTips.getState().seen);
  if (seen.has(id)) return;
  seen.add(id);
  useTips.setState({ seen });
  void openDb()
    .then((db) => setSetting(db, KEY, [...seen]))
    .catch(() => undefined);
}

/** Shows every tip again. */
export function resetTips(): void {
  useTips.setState({ seen: new Set() });
  void openDb()
    .then((db) => setSetting(db, KEY, []))
    .catch(() => undefined);
}
