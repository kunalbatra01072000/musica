import { router } from 'expo-router';
import { AppState } from 'react-native';

import type { TrackRow } from '../db/repos/library';
import { toast, useToast } from '../store/toast';
import { showActions } from '../ui/sheets';
import {
  cancelGeneration,
  downloadModel,
  generatorAvailable,
  installedModel,
  type ModelKind,
  TranscribeCancelled,
  TranscribeError,
  transcribeTrack,
  WHISPER_MODELS,
} from './generate';

let busy = false;

async function withProgress<T>(message: string, icon: string, run: (p: (f: number) => void) => Promise<T>, onStop?: () => void) {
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
  const lines = await withProgress('Listening for lyrics…', 'mic', (p) => transcribeTrack(t, p), cancelGeneration);
  if (!lines) {
    toast('No words heard in this song', 'help-circle');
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
  const msg = String((e as Error)?.message ?? e);
  toast(e instanceof TranscribeError ? msg : `Couldn't generate lyrics: ${msg}`, 'alert-circle');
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
 * ready. Nothing happens if the sheet is dismissed.
 */
export function withSpeechModel(then: () => Promise<void> | void): void {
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
    subtitle: 'One-time download. Songs are transcribed on this phone.',
    actions: (Object.keys(WHISPER_MODELS) as ModelKind[]).map((k) => ({
      label: `${WHISPER_MODELS[k].label} · ${WHISPER_MODELS[k].mb} MB`,
      icon: k === 'small' ? 'sparkles-outline' : 'download-outline',
      onPress: () =>
        void exclusive(async () => {
          try {
            await withProgress(`Downloading speech model (${WHISPER_MODELS[k].mb} MB)…`, 'cloud-download', (p) =>
              downloadModel(k, p),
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

/** "Generate lyrics": transcribes the song on this phone (downloading the model first if needed). */
export function generateLyricsFlow(t: TrackRow): Promise<void> {
  withSpeechModel(() => exclusive(() => transcribe(t)));
  return Promise.resolve();
}
