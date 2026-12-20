import { AppState } from 'react-native';
import { create } from 'zustand';

import { openDb } from '../db/client';
import { getTracksByIds, LONG_FORM_SECONDS } from '../db/repos/library';
import { lyricsProgress, nextLyricsCandidate, recordLyricsAttempt } from '../db/repos/lyrics';
import { getSetting, setSetting } from '../db/repos/settings';
import { useAnalysis } from '../ml/queue';
import { currentTrack, usePlayer } from '../player/store';
import { bumpLibrary } from '../store/library';
import { toast, useToast } from '../store/toast';
import { usePrepare } from '../studio/prepare';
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
  /** The song being transcribed and how far along it is (0..1), for the lyrics view. */
  currentId: number | null;
  progress: number;
}

export const useAutoLyrics = create<AutoLyricsState>(() => ({
  enabled: false,
  running: false,
  found: 0,
  none: 0,
  left: 0,
  current: null,
  currentId: null,
  progress: 0,
}));

let loop: Promise<void> | null = null;
let stopRequested = false;
/** Songs given lyrics since new songs were announced; reported when the queue empties. */
let announced: { added: number } | null = null;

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
        // Foreground only (iOS has no GPU in the background), and after genre detection and
        // Studio preparing a song (each loads a big model).
        if (
          AppState.currentState !== 'active' ||
          useAnalysis.getState().running ||
          usePrepare.getState().trackId !== null
        ) {
          await wait(3000);
          continue;
        }
        const playing = currentTrack(usePlayer.getState())?.id;
        const id = await nextLyricsCandidate(db, LONG_FORM_SECONDS, retryBefore, playing);
        if (id === null) break;
        const [t] = await getTracksByIds(db, [id]);
        if (!t) break;
        useAutoLyrics.setState({ current: t.title, currentId: id, progress: 0 });
        try {
          let shown = 0;
          const lines = await transcribeTrack(
            t,
            (f) => {
              // Whisper reports every percent; a few steps are enough for the UI.
              if (f - shown >= 0.02 || f >= 1) {
                shown = f;
                useAutoLyrics.setState({ progress: f });
              }
            },
            'auto',
          );
          await recordLyricsAttempt(db, id, lines ? 'found' : 'none');
          if (lines && announced) announced.added++;
        } catch (e) {
          // A song you asked for took over: this one is tried again next.
          if (e instanceof TranscribeCancelled) continue;
          if (e instanceof TranscribeError && e.message.startsWith("Couldn't load the speech model")) {
            toast(e.message, 'alert-circle');
            break;
          }
          await recordLyricsAttempt(db, id, 'error');
        } finally {
          useAutoLyrics.setState({ currentId: null, progress: 0 });
        }
        useAutoLyrics.setState(await lyricsProgress(db, LONG_FORM_SECONDS));
        bumpLibrary();
      }
    } finally {
      loop = null;
      useAutoLyrics.setState({ running: false, current: null, currentId: null, progress: 0 });
      void refreshAutoLyrics();
      const done = announced;
      announced = null;
      if (done?.added && !stopRequested)
        toast(`Lyrics added to ${done.added} song${done.added > 1 ? 's' : ''}`, 'musical-notes');
    }
  })();
}

/**
 * After imports and at launch: keeps going when it's on. After an import (`announce`), says that
 * lyrics are being written, and how many were added once the queue is done.
 */
export async function autoLyricsForNewTracks(announce = false): Promise<void> {
  await refreshAutoLyrics();
  const s = useAutoLyrics.getState();
  if (!s.enabled || !generatorAvailable() || !installedModel()) return;
  if (announce && s.left) {
    announced ??= { added: 0 };
    const message = `Writing lyrics for ${s.left} song${s.left > 1 ? 's' : ''} in the background`;
    // After the import's own "… added" toast has gone.
    let tries = 0;
    const show = () => {
      if (useToast.getState().toast && ++tries < 20) setTimeout(show, 500);
      else toast(message, 'sparkles-outline');
    };
    setTimeout(show, 1500);
  }
  startAutoLyrics();
}
