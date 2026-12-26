import { router } from 'expo-router';
import { AppState, PermissionsAndroid, Platform } from 'react-native';

import { openDb } from '../db/client';
import { getTracksByIds, type TrackRow } from '../db/repos/library';
import { getSetting, setSetting } from '../db/repos/settings';
import { userMessage } from '../lib/errors';
import { MusicaStudio } from '../native/studio';
import { toast } from '../store/toast';
import { studioModelInstalled } from './model';
import {
  cancelPrepare,
  preparedAsset,
  prepareSong,
  type QueuedSong,
  timeWordsLater,
  usePrepare,
} from './prepare';

/**
 * Karaoke preparation runs in the background, one song at a time: tapping Sing on a song that
 * isn't ready queues it and you keep listening. The queue survives restarts, and a notification
 * says when a song is ready. (On iOS the work pauses while musica is suspended, i.e. in the
 * background and not playing, and the words are timed once musica is back in front.)
 */

const QUEUE_KEY = 'studio.queue';

const asQueued = (t: TrackRow): QueuedSong => ({
  trackId: t.id,
  title: t.title,
  artist: t.artist,
  artwork: t.artwork,
});

/** Where a song is: being prepared, waiting, or neither. */
export function prepareState(trackId: number): 'running' | 'queued' | null {
  const s = usePrepare.getState();
  if (s.current?.trackId === trackId) return 'running';
  return s.queue.some((q) => q.trackId === trackId) ? 'queued' : null;
}

async function persist(): Promise<void> {
  const s = usePrepare.getState();
  const ids = [...(s.current ? [s.current.trackId] : []), ...s.queue.map((q) => q.trackId)];
  await setSetting(await openDb(), QUEUE_KEY, ids);
}

let asked = false;

/**
 * Asks once (per launch) to show notifications, so "ready" can reach you outside musica. Asked when
 * something long starts (karaoke prep, a remix), not on first play: media controls don't need it.
 */
export async function askForNotifications(): Promise<void> {
  if (asked || !MusicaStudio) return;
  asked = true;
  try {
    if (Platform.OS === 'android' && Number(Platform.Version) >= 33)
      await PermissionsAndroid.request('android.permission.POST_NOTIFICATIONS');
    else await MusicaStudio.requestNotifications();
  } catch {
    // Not fatal: musica still shows a toast when it's open.
  }
}

function tell(title: string, body: string, icon: 'mic' | 'alert-circle', singId?: number): void {
  if (AppState.currentState === 'active' || !MusicaStudio)
    toast(
      body,
      icon,
      singId ? { label: 'Sing', onPress: () => router.push(`/sing/${singId}`) } : undefined,
    );
  else MusicaStudio.notify(title, body);
}

/** Queues a song for karaoke. Returns false if it's already prepared, queued or being prepared. */
export async function queuePrepare(t: TrackRow, quiet = false): Promise<boolean> {
  if (prepareState(t.id) || (await preparedAsset(t.id))) return false;
  usePrepare.setState((s) => ({ queue: [...s.queue, asQueued(t)] }));
  await persist();
  if (!quiet) void askForNotifications();
  void pump();
  return true;
}

/** Songs worth preparing for karaoke: not recordings, remixes or audiobooks. */
export const preparable = (
  t: Pick<TrackRow, 'id' | 'longForm' | 'originalName' | 'duration'>,
): boolean => t.id > 0 && !t.longForm && !t.originalName?.startsWith('remix-') && t.duration >= 20;

/**
 * "Prepare all" (an album's or a playlist's ⋯ menu): queues each song that isn't ready yet, in
 * order. Returns how many were queued and how many were already ready or on the way.
 */
export async function prepareAll(tracks: TrackRow[]): Promise<{ queued: number; already: number }> {
  let queued = 0;
  let already = 0;
  for (const t of tracks) {
    if (!preparable(t)) continue;
    if (await queuePrepare(t, queued > 0)) queued++;
    else already++;
  }
  return { queued, already };
}

/** Stops preparing a song (if it's the current one) or takes it out of the queue. */
export async function cancelQueued(trackId: number): Promise<void> {
  const s = usePrepare.getState();
  if (s.current?.trackId === trackId) cancelPrepare();
  else usePrepare.setState({ queue: s.queue.filter((q) => q.trackId !== trackId) });
  await persist();
}

let pumping = false;

async function pump(): Promise<void> {
  if (pumping) return;
  pumping = true;
  try {
    const db = await openDb();
    for (;;) {
      const next = usePrepare.getState().queue[0];
      if (!next) break;
      if (!studioModelInstalled()) break;
      usePrepare.setState((s) => ({ current: next, queue: s.queue.slice(1) }));
      try {
        const [t] = await getTracksByIds(db, [next.trackId]);
        if (!t) continue;
        await prepareSong(t);
        tell('Karaoke ready', `"${t.title}" is ready to sing`, 'mic', t.id);
      } catch (e) {
        const msg = String((e as Error)?.message ?? e);
        if (msg !== 'Cancelled')
          tell('Karaoke', `Couldn't get "${next.title}" ready. ${userMessage(e, 'Try again later')}`, 'alert-circle');
      } finally {
        usePrepare.setState({ current: null });
        await persist();
      }
    }
  } finally {
    pumping = false;
  }
  void timeWordsLater();
}

/** At launch: picks the queue up where it was left (e.g. musica was closed mid-way). */
export async function resumePrepareQueue(): Promise<void> {
  const db = await openDb();
  const ids = await getSetting<number[]>(db, QUEUE_KEY, []);
  if (ids.length) {
    const tracks = await getTracksByIds(db, ids);
    const byId = new Map(tracks.map((t) => [t.id, t]));
    for (const id of ids) {
      const t = byId.get(id);
      if (t) await queuePrepare(t, true);
    }
    await persist();
  }
  // Words left to time from earlier (e.g. prepared while musica was in the background).
  void timeWordsLater();
  AppState.addEventListener('change', (st) => {
    if (st === 'active') void timeWordsLater();
  });
}
