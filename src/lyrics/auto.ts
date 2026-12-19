import { AppState } from 'react-native';
import { create } from 'zustand';

import { openDb } from '../db/client';
import { getTracksByIds, LONG_FORM_SECONDS } from '../db/repos/library';
import { lyricsProgress, nextLyricsCandidate, recordLyricsAttempt } from '../db/repos/lyrics';
import { getSetting, setSetting } from '../db/repos/settings';
import { useAnalysis } from '../ml/queue';
import { bumpLibrary } from '../store/library';
import { toast } from '../store/toast';
import {
  autoTranscribing,
  cancelGeneration,
  generatorAvailable,
  installedModel,
  TranscribeCancelled,
  TranscribeError,
  transcribeTrack,
} from './generate';

/**
 * "Lyrics for every song": transcribes songs without lyrics one at a time with the speech model,
 * while musica is open and nothing heavier (genre detection) is running.
 */
interface AutoLyricsState {
  enabled: boolean;
  running: boolean;
  /** Songs given lyrics / with no words heard / still to do. */
  found: number;
  none: number;
  left: number;
  current: string | null;
}

export const useAutoLyrics = create<AutoLyricsState>(() => ({
  enabled: false,
  running: false,
  found: 0,
  none: 0,
  left: 0,
  current: null,
}));

let loop: Promise<void> | null = null;
let stopRequested = false;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function refreshAutoLyrics(): Promise<void> {
  const db = await openDb();
  const enabled = await getSetting(db, 'lyrics.auto', false);
  useAutoLyrics.setState({ enabled, ...(await lyricsProgress(db, LONG_FORM_SECONDS)) });
}

/** Turns background lyrics on or off (the speech model must be installed to turn it on). */
export async function setAutoLyrics(on: boolean): Promise<void> {
  useAutoLyrics.setState({ enabled: on });
  await setSetting(await openDb(), 'lyrics.auto', on);
  if (on) startAutoLyrics(true);
  else {
    stopRequested = true;
    if (autoTranscribing()) cancelGeneration();
  }
}

/** Starts (or resumes) the background generator if it's on. `retryErrors` retries failed songs. */
export function startAutoLyrics(retryErrors = false): void {
  if (loop || !generatorAvailable()) return;
  const retryBefore = retryErrors ? Date.now() : 0;
  stopRequested = false;
  loop = (async () => {
    const db = await openDb();
    if (!(await getSetting(db, 'lyrics.auto', false))) return;
    useAutoLyrics.setState({ enabled: true, running: true });
    try {
      while (!stopRequested) {
        if (!installedModel()) {
          await setAutoLyrics(false);
          toast('Lyrics for every song is off: the speech model was removed', 'information-circle');
          break;
        }
        // Foreground only (iOS has no GPU in the background), and after genre detection.
        if (AppState.currentState !== 'active' || useAnalysis.getState().running) {
          await wait(3000);
          continue;
        }
        const id = await nextLyricsCandidate(db, LONG_FORM_SECONDS, retryBefore);
        if (id === null) break;
        const [t] = await getTracksByIds(db, [id]);
        if (!t) break;
        useAutoLyrics.setState({ current: t.title });
        try {
          const lines = await transcribeTrack(t, undefined, 'auto');
          await recordLyricsAttempt(db, id, lines ? 'found' : 'none');
        } catch (e) {
          // A song you asked for took over: this one is tried again next.
          if (e instanceof TranscribeCancelled) continue;
          if (e instanceof TranscribeError && e.message.startsWith("Couldn't load the speech model")) {
            toast(e.message, 'alert-circle');
            break;
          }
          await recordLyricsAttempt(db, id, 'error');
        }
        useAutoLyrics.setState(await lyricsProgress(db, LONG_FORM_SECONDS));
        bumpLibrary();
      }
    } finally {
      loop = null;
      useAutoLyrics.setState({ running: false, current: null });
      void refreshAutoLyrics();
    }
  })();
}

/** After imports and at launch: keeps going when it's on. */
export async function autoLyricsForNewTracks(): Promise<void> {
  await refreshAutoLyrics();
  if (useAutoLyrics.getState().enabled) startAutoLyrics();
}
