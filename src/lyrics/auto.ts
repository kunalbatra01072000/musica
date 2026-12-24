import { AppState } from 'react-native';
import { create } from 'zustand';

import { openDb } from '../db/client';
import { getTracksByIds, LONG_FORM_SECONDS } from '../db/repos/library';
import {
  lyricsProgress,
  nextLyricsCandidate,
  nextOnlineLyricsCandidate,
  recordLyricsAttempt,
} from '../db/repos/lyrics';
import { getSetting, setSetting } from '../db/repos/settings';
import { useAnalysis } from '../ml/queue';
import { loadOnline } from '../online/settings';
import { currentTrack, usePlayer } from '../player/store';
import { bumpLyricsSoon } from '../store/library';
import { toast, useToast } from '../store/toast';
import { studioBusy } from '../studio/prepare';
import {
  autoTranscribing,
  cancelGeneration,
  generatorAvailable,
  installedModel,
  TranscribeCancelled,
  TranscribeError,
  transcribeTrack,
} from './generate';
import { lyricsFromOnline } from './online';

/**
 * "Lyrics for every song": gives songs without lyrics their lyrics in the background, while
 * musica is open. With internet lookups on they're looked up online first (LRCLIB, a fraction of
 * a second each); the speech model, when installed, transcribes the songs not found, one at a time
 * and only while nothing heavier (genre detection, Studio) is running.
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

/** The speech model can transcribe here (it's in this build and downloaded). */
const modelReady = () => generatorAvailable() && !!installedModel();

export async function refreshAutoLyrics(): Promise<void> {
  const db = await openDb();
  const enabled = await getSetting(db, 'lyrics.auto', false);
  useAutoLyrics.setState({
    enabled,
    ...(await lyricsProgress(db, LONG_FORM_SECONDS, modelReady())),
  });
}

/** Turns background lyrics on or off (needs internet lookups or the speech model). */
export async function setAutoLyrics(on: boolean): Promise<void> {
  useAutoLyrics.setState({ enabled: on });
  await setSetting(await openDb(), 'lyrics.auto', on);
  if (on) startAutoLyrics(true);
  else {
    stopRequested = true;
    if (autoTranscribing()) cancelGeneration();
  }
}

/** Starts (or resumes) the background lyrics if it's on. `retryErrors` retries failed songs. */
export function startAutoLyrics(retryErrors = false): void {
  if (loop) return;
  const retryBefore = retryErrors ? Date.now() : 0;
  stopRequested = false;
  loop = (async () => {
    const db = await openDb();
    if (!(await getSetting(db, 'lyrics.auto', false))) return;
    useAutoLyrics.setState({ enabled: true, running: true });
    // Several network failures in a row: leave the rest for next time.
    let offlineMisses = 0;
    try {
      while (!stopRequested) {
        const online = (await loadOnline()) && offlineMisses < 3;
        const model = modelReady();
        if (!online && !model && offlineMisses < 3) {
          await setAutoLyrics(false);
          toast(
            'Lyrics for every song is off: turn on internet lookups or download the speech model',
            'information-circle',
          );
          break;
        }
        if (AppState.currentState !== 'active') {
          await wait(3000);
          continue;
        }
        const playing = currentTrack(usePlayer.getState())?.id;
        if (online) {
          const id = await nextOnlineLyricsCandidate(db, LONG_FORM_SECONDS, playing);
          if (id !== null) {
            const [t] = await getTracksByIds(db, [id]);
            if (!t) break;
            const r = await lyricsFromOnline(db, t);
            offlineMisses = r === 'error' ? offlineMisses + 1 : 0;
            if (r === 'found' && announced) announced.added++;
            useAutoLyrics.setState(await lyricsProgress(db, LONG_FORM_SECONDS, model));
            continue;
          }
        }
        if (!model) break;
        // Foreground only (iOS has no GPU in the background), and not during genre detection or
        // Studio (preparing a song loads a big model; singing needs the CPU for glitch-free audio).
        if (useAnalysis.getState().running || studioBusy()) {
          await wait(3000);
          continue;
        }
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
        useAutoLyrics.setState(await lyricsProgress(db, LONG_FORM_SECONDS, true));
        bumpLyricsSoon();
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
  if (!s.enabled || (!(await loadOnline()) && !modelReady())) return;
  if (announce && s.left) {
    announced ??= { added: 0 };
    const message = `Finding lyrics for ${s.left} song${s.left > 1 ? 's' : ''} in the background`;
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
