import { openDb } from '../db/client';
import { heavyJobBusy } from '../lib/heavyJobs';
import { makeRemix, remixAvailable } from './job';
import { loadRemixLengths, useRemixLengths } from './settings';
import { weeklyStatus } from './week';

let checking = false;

/**
 * With "Your week in a mix, every week" on: makes the weekly mix when one is due and nothing
 * heavy is running. Only while musica is open (iOS gives a sideloaded app no reliable
 * background time). Quiet: musica says when it's ready, like any remix.
 */
export async function maybeMakeWeeklyMix(now = Date.now()): Promise<boolean> {
  if (checking || !remixAvailable() || heavyJobBusy()) return false;
  checking = true;
  try {
    await loadRemixLengths();
    if (!useRemixLengths.getState().weeklyAuto) return false;
    const status = await weeklyStatus(await openDb(), now);
    if (!status.due || heavyJobBusy()) return false;
    await makeRemix({ kind: 'mix', recipe: { mode: 'weekly' } });
    return true;
  } catch {
    return false;
  } finally {
    checking = false;
  }
}
