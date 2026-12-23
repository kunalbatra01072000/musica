import { router } from 'expo-router';

import type { TrackRow } from '../db/repos/library';
import type { Recording } from '../db/repos/studio';
import { toast } from '../store/toast';
import { studioModelInstalled } from './model';
import { preparedAsset } from './prepare';
import { prepareState, queuePrepare } from './queue';
import { layeringAvailable } from './recordings';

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

/**
 * Vocal layering: opens the karaoke screen over a recording, to sing another voice (a harmony,
 * a double, an ad-lib) on top of it.
 */
export async function singOver(r: Recording): Promise<void> {
  if (r.trackId === null) {
    toast('The song is no longer in your library', 'alert-circle');
    return;
  }
  if (!layeringAvailable()) {
    toast('Install the latest musica build to sing over a recording', 'alert-circle');
    return;
  }
  if (!studioModelInstalled()) {
    toast('Download the singing model first', 'mic');
    router.push('/studio');
    return;
  }
  if (!(await preparedAsset(r.trackId))) {
    toast('Prepare the song for karaoke again first (Sing on the song)', 'mic');
    return;
  }
  router.push({ pathname: '/sing/[id]', params: { id: String(r.trackId), over: String(r.id) } });
}
