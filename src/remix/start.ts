import { router } from 'expo-router';
import { userMessage } from '../lib/errors';

import { toast } from '../store/toast';
import { askForNotifications } from '../studio/queue';
import { makeRemix, remixAvailable, type RemixRequest, useRemixJob } from './job';

/**
 * Makes a remix in the background: you keep using musica (Home and the remix page show its
 * progress), and a toast or notification says when it's ready.
 */
export async function startRemix(req: RemixRequest): Promise<void> {
  if (!remixAvailable()) {
    toast('Remixes need the latest app build', 'alert-circle');
    return;
  }
  if (useRemixJob.getState().running) {
    toast('musica is already making a remix. Try again when it’s ready', 'color-wand');
    return;
  }
  toast('Making your remix. musica lets you know when it’s ready', 'color-wand');
  void askForNotifications();
  try {
    await makeRemix(req);
  } catch (e) {
    toast(userMessage(e, 'Couldn’t make the remix'), 'alert-circle');
  }
}

/** Opens the remix maker with songs preselected. */
export const remixSongs = (ids: number[]) =>
  router.push({ pathname: '/remix/new', params: { ids: ids.join(',') } });
