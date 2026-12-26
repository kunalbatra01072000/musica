import { router } from 'expo-router';
import { AppState } from 'react-native';
import { create } from 'zustand';

import type { TrackRow } from '../db/repos/library';
import { openDb } from '../db/client';
import { userMessage } from '../lib/errors';
import { loadOnline } from '../online/settings';
import { currentTrack, usePlayer } from '../player/store';
import { toast, useToast } from '../store/toast';
import { bumpLyrics } from '../store/library';
import { showActions } from '../ui/sheets';
import { useAutoLyrics } from './auto';
import type { EditLine } from './editor';
import {
  AlreadyEnglish,
  cancelGeneration,
  downloadModel,
  generatorAvailable,
  installedModel,
  type ModelKind,
  TranscribeCancelled,
  TranscribeError,
  transcribeTrack,
  translateTrack,
  WHISPER_MODELS,
} from './generate';
import { setMeaning } from './meaning';
import { lyricsFromOnline } from './online';

let busy = false;

/** The song you asked lyrics for, and how far along it is (0..1). */
export const useLyricsJob = create<{ trackId: number | null; progress: number }>(() => ({
  trackId: null,
  progress: 0,
}));

/** How far lyrics for this song are (asked for or written in the background), or null. */
export function useLyricsWriting(trackId: number | null | undefined): number | null {
  const mine = useLyricsJob((s) => (trackId != null && s.trackId === trackId ? s.progress : null));
  const auto = useAutoLyrics((s) =>
    trackId != null && s.currentId === trackId ? s.progress : null,
  );
  return mine ?? auto;
}

/** Stops the lyrics you asked for. */
export const stopLyricsJob = () => cancelGeneration();

async function withProgress<T>(
  message: string,
  icon: string,
  run: (p: (f: number) => void) => Promise<T>,
  onStop?: () => void,
) {
  const id = useToast.getState().show({
    message,
    icon,
    progress: 0,
    sticky: true,
    action: onStop ? { label: 'Stop', onPress: onStop } : undefined,
  });
  try {
    return await run((f) => useToast.getState().update(id, { progress: f }));
  } finally {
    useToast.getState().hide(id);
  }
}

async function transcribe(t: TrackRow) {
  // The playing song shows its progress in the player (spinner on the lyrics button and in the
  // lyrics view); any other song gets a progress toast.
  const inPlayer = currentTrack(usePlayer.getState())?.id === t.id;
  let shown = 0;
  const report = (f: number) => {
    if (f - shown >= 0.02 || f >= 1) {
      shown = f;
      useLyricsJob.setState({ progress: f });
    }
  };
  useLyricsJob.setState({ trackId: t.id, progress: 0 });
  let lines: Awaited<ReturnType<typeof transcribeTrack>>;
  try {
    lines = inPlayer
      ? await transcribeTrack(t, report)
      : await withProgress(
          'Listening for lyrics…',
          'mic',
          (p) => transcribeTrack(t, p),
          cancelGeneration,
        );
  } finally {
    useLyricsJob.setState({ trackId: null, progress: 0 });
  }
  if (!lines) {
    toast('No words heard in this song', 'help-circle');
    return;
  }
  if (inPlayer) {
    toast('Lyrics ready', 'document-text', {
      label: 'Check timing',
      onPress: () => router.push(`/lyrics/${t.id}`),
    });
    return;
  }
  toast('Lyrics ready · check the timing', 'document-text');
  router.push(`/lyrics/${t.id}`);
}

/** Shown for any failure; transcription errors already say which step failed. */
function reportError(e: unknown) {
  if (e instanceof TranscribeCancelled) {
    toast('Stopped', 'stop-circle');
    return;
  }
  toast(
    e instanceof TranscribeError
      ? userMessage(e, 'Couldn’t generate lyrics')
      : userMessage(e, 'Couldn’t generate lyrics. Try again'),
    'alert-circle',
  );
}

/** One lyrics job at a time, including a model download and the transcription after it. */
async function exclusive(run: () => Promise<void>): Promise<void> {
  if (busy) {
    toast('Already working on lyrics', 'hourglass');
    return;
  }
  busy = true;
  try {
    await run();
  } catch (e) {
    reportError(e);
  } finally {
    busy = false;
  }
}

/**
 * Offers the speech model download (if it isn't installed yet), then calls `then` once it's
 * ready. Nothing happens if the sheet is dismissed. `why` leads the sheet's text.
 */
export function withSpeechModel(then: () => Promise<void> | void, why?: string): void {
  if (!generatorAvailable()) {
    toast('Install the latest musica build to transcribe lyrics', 'information-circle');
    return;
  }
  if (installedModel()) {
    void then();
    return;
  }
  showActions({
    title: 'Download the speech model?',
    subtitle: `${why ? `${why} ` : ''}One-time download. Songs are transcribed on this phone.`,
    actions: (Object.keys(WHISPER_MODELS) as ModelKind[]).map((k) => ({
      label: `${WHISPER_MODELS[k].label} · ${WHISPER_MODELS[k].mb} MB`,
      icon: k === 'small' ? 'sparkles-outline' : 'download-outline',
      onPress: () =>
        void exclusive(async () => {
          try {
            await withProgress(
              `Downloading speech model (${WHISPER_MODELS[k].mb} MB)…`,
              'cloud-download',
              (p) => downloadModel(k, p),
            );
          } catch {
            toast('Download failed · check your connection', 'cloud-offline');
            return;
          }
          // Transcribing needs the app in front (iOS can't use the GPU in the background), and a
          // long download often ends with the user elsewhere.
          if (AppState.currentState !== 'active') {
            toast('Speech model ready', 'checkmark-circle');
            return;
          }
          busy = false;
          await then();
        }),
    })),
  });
}

/**
 * "Meaning": the playing song's lyrics in English, translated on this phone by the speech model
 * (offered for download first if needed). Stored, then shown under the lyrics.
 */
export function meaningFlow(t: TrackRow): void {
  withSpeechModel(
    () =>
      exclusive(async () => {
        let lines: EditLine[];
        try {
          lines = await withProgress(
            'Translating the lyrics…',
            'language',
            (p) => translateTrack(t, p),
            cancelGeneration,
          );
        } catch (e) {
          if (e instanceof AlreadyEnglish) {
            toast('This song is in English already', 'language');
            return;
          }
          throw e;
        }
        if (!lines.length) {
          toast('No words heard to translate', 'help-circle');
          return;
        }
        await setMeaning(await openDb(), t.id, lines);
        useMeaning.setState({ shown: true });
        bumpLyrics();
        toast('Meaning ready · translated on this phone, so it’s approximate', 'language');
      }),
    'Translating uses the speech model.',
  );
}

/** Whether the lyrics show their meaning under each line (when there is one). */
export const useMeaning = create<{ shown: boolean }>(() => ({ shown: true }));

/**
 * "Get lyrics": with internet lookups on, looks the song up online first (unless its lyrics
 * already came from there); otherwise, or when it isn't found, transcribes it on this phone
 * (downloading the speech model first if needed).
 */
export async function generateLyricsFlow(t: TrackRow): Promise<void> {
  if (busy) {
    toast('Already working on lyrics', 'hourglass');
    return;
  }
  const db = await openDb();
  const fromOnline = await db.get<{ n: number }>(
    "SELECT 1 AS n FROM lyrics WHERE track_id = ? AND source = 'online'",
    [t.id],
  );
  let why: string | undefined;
  if (!fromOnline && (await loadOnline())) {
    busy = true;
    const id = useToast.getState().show({ message: 'Looking up lyrics…', icon: 'search', sticky: true });
    let r: Awaited<ReturnType<typeof lyricsFromOnline>>;
    try {
      r = await lyricsFromOnline(db, t);
    } finally {
      useToast.getState().hide(id);
      busy = false;
    }
    if (r === 'found') {
      toast('Lyrics found', 'document-text');
      return;
    }
    why = r === 'error' ? 'Couldn’t reach the lyrics service.' : 'No lyrics found online.';
    if (!generatorAvailable()) {
      toast(why, r === 'error' ? 'cloud-offline' : 'help-circle');
      return;
    }
  }
  withSpeechModel(() => exclusive(() => transcribe(t)), why);
}
