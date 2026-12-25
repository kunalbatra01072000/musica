import { create } from 'zustand';

import { openDb } from '../db/client';
import { getSetting, setSetting } from '../db/repos/settings';

/** Settings → Voice assistant. Spoken replies are off by default (the card and a tap say it). */
export const useVoicePrefs = create<{ spoken: boolean; loaded: boolean }>(() => ({
  spoken: false,
  loaded: false,
}));

export async function loadVoicePrefs(): Promise<void> {
  if (useVoicePrefs.getState().loaded) return;
  const spoken = await getSetting(await openDb(), 'voice.spoken', false);
  useVoicePrefs.setState({ spoken, loaded: true });
}

export async function setSpoken(spoken: boolean): Promise<void> {
  useVoicePrefs.setState({ spoken, loaded: true });
  await setSetting(await openDb(), 'voice.spoken', spoken);
}
