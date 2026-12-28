import { router } from 'expo-router';

import type { TrackRow } from '../db/repos/library';
import { toast } from '../store/toast';
import { studioModelInstalled } from '../studio/model';
import { preparedAsset } from '../studio/prepare';
import { prepareState, queuePrepare } from '../studio/queue';
import { guitarAvailable } from './model';

/**
 * "Play guitar": a song prepared for karaoke opens Guitar mode (its backing is the karaoke
 * instrumental); otherwise it's prepared in the background first, like Sing.
 */
export async function playGuitar(t: TrackRow, beforeOpen?: () => void): Promise<void> {
  if (!guitarAvailable()) {
    toast('Install the latest musica build to use Guitar mode', 'information-circle');
    return;
  }
  if (!studioModelInstalled()) {
    toast('Download the singing model first', 'mic');
    router.push('/studio');
    return;
  }
  if (await preparedAsset(t.id)) {
    beforeOpen?.();
    router.push(`/guitar/${t.id}`);
    return;
  }
  const view = { label: 'View', onPress: () => router.push('/karaoke') };
  if (prepareState(t.id)) {
    toast(`"${t.title}" is already getting ready`, 'time-outline', view);
    return;
  }
  await queuePrepare(t);
  toast(`Getting "${t.title}" ready. Then open Play guitar again.`, 'musical-notes', {
    label: 'Practice sheet',
    onPress: () => openPracticeSheet(t),
  });
}

/** The silent practice sheet: chords and strumming written out. Works before a song is prepared. */
export function openPracticeSheet(t: Pick<TrackRow, 'id'>, beforeOpen?: () => void): void {
  if (!guitarAvailable()) {
    toast('Install the latest musica build to use Guitar mode', 'information-circle');
    return;
  }
  beforeOpen?.();
  router.push(`/guitar/sheet/${t.id}`);
}
