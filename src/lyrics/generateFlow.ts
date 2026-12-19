import { router } from 'expo-router';

import type { TrackRow } from '../db/repos/library';
import { fetchLyricsFor } from '../online/apply';
import { loadOnline } from '../online/settings';
import { bumpLibrary } from '../store/library';
import { toast, useToast } from '../store/toast';
import { showActions } from '../ui/sheets';
import {
  cancelGeneration,
  downloadModel,
  generatorAvailable,
  installedModel,
  type ModelKind,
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

function askForModel(t: TrackRow) {
  showActions({
    title: 'Download the speech model?',
    subtitle: 'One-time download. Songs are transcribed on this phone.',
    actions: (Object.keys(WHISPER_MODELS) as ModelKind[]).map((k) => ({
      label: `${WHISPER_MODELS[k].label} · ${WHISPER_MODELS[k].mb} MB`,
      icon: k === 'small' ? 'sparkles-outline' : 'download-outline',
      onPress: async () => {
        try {
          await withProgress(`Downloading speech model (${WHISPER_MODELS[k].mb} MB)…`, 'cloud-download', (p) =>
            downloadModel(k, p),
          );
        } catch {
          toast('Download failed · check your connection', 'cloud-offline');
          return;
        }
        await transcribe(t);
      },
    })),
  });
}

/** "Generate lyrics": LRCLIB when internet lookups are on, otherwise (or if not found) Whisper. */
export async function generateLyricsFlow(t: TrackRow): Promise<void> {
  if (busy) {
    toast('Already working on lyrics', 'hourglass');
    return;
  }
  busy = true;
  try {
    if (await loadOnline()) {
      try {
        const r = await withProgress('Looking up lyrics…', 'cloud-download', () => fetchLyricsFor(t));
        if (r === 'synced' || r === 'plain') {
          bumpLibrary();
          toast(r === 'synced' ? 'Found synced lyrics' : 'Found lyrics · tap along to sync them', 'document-text');
          router.push(`/lyrics/${t.id}`);
          return;
        }
      } catch {
        // offline: fall through to transcription
      }
    }
    if (!generatorAvailable()) {
      toast('Install the latest musica build to transcribe lyrics', 'information-circle');
      return;
    }
    if (!installedModel()) return askForModel(t);
    await transcribe(t);
  } catch (e) {
    toast(`Couldn't generate lyrics: ${(e as Error).message}`, 'alert-circle');
  } finally {
    busy = false;
  }
}
