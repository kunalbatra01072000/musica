import { router } from 'expo-router';

import type { TrackRow } from '../db/repos/library';
import { toast } from '../store/toast';
import { studioModelInstalled } from './model';
import { preparedAsset } from './prepare';
import { prepareState, queuePrepare } from './queue';

/**
 * The Sing button: a prepared song opens the karaoke screen; otherwise it's queued to be
 * prepared in the background (you keep listening) and musica says when it's ready.
 * `beforeOpen` runs only when the karaoke screen opens (e.g. to close the player).
 */
export async function sing(t: TrackRow, beforeOpen?: () => void): Promise<void> {
  if (!studioModelInstalled()) {
    toast('Download the singing model first', 'mic');
    router.push('/studio');
    return;
  }
  if (await preparedAsset(t.id)) {
    beforeOpen?.();
    router.push(`/sing/${t.id}`);
    return;
  }
  const view = { label: 'View', onPress: () => router.push('/karaoke') };
  if (prepareState(t.id)) {
    toast(`"${t.title}" is already getting ready`, 'time-outline', view);
    return;
  }
  await queuePrepare(t);
  toast(`Getting "${t.title}" ready for karaoke. We'll let you know.`, 'mic', view);
}
