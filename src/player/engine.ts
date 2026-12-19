import { Asset } from 'expo-asset';
import {
  type AudioPlaylist,
  type AudioPlaylistStatus,
  createAudioPlaylist,
  requestNotificationPermissionsAsync,
  setAudioModeAsync,
} from 'expo-audio';
import { AppState, Platform } from 'react-native';

import nowPlayingFallback from '../../assets/now-playing.jpg';
import { openDb } from '../db/client';
import {
  getTracksByIds,
  markPlayCompleted,
  recordPlayEvent,
  type TrackRow,
  updateDuration,
} from '../db/repos/library';
import { getSetting, setSetting } from '../db/repos/settings';
import { absUri } from '../lib/paths';
import { bumpLibrary } from '../store/library';
import {
  insertAt,
  move as moveItem,
  PlayTracker,
  removeAt,
  shuffled,
  shuffleUpcoming,
  unshuffle,
} from './queue';
import { currentTrack, type PlayerState, type RepeatMode, usePlayer } from './store';

/**
 * The native playlist mirrors a window of the JS queue: queue[winStart .. winStart + winLen).
 * Keeping the window small keeps huge queues (e.g. "shuffle all") cheap on the native side,
 * while next/previous on the lock screen still work natively inside the window.
 *
 * Native events arrive asynchronously, possibly after further structural changes, so the engine
 * never trusts event payloads for indexes: it re-reads the live native `currentIndex` and ignores
 * samples while the native list and the window are out of sync.
 */
const BEHIND = 10;
const AHEAD = 40;
const REFILL_AT = 5;

let playlist: AudioPlaylist | null = null;
let init: Promise<AudioPlaylist> | null = null;
let winStart = 0;
let winLen = 0;
let tracker: PlayTracker | null = null;
const trackerEvents = new WeakMap<PlayTracker, Promise<number>>();
let lastPos = 0;
let structural: Promise<unknown> = Promise.resolve();
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let restoring: Promise<void> | null = null;
let restored = false;

const set = (p: Partial<PlayerState>) => usePlayer.setState(p);
const get = () => usePlayer.getState();

const source = (t: TrackRow) => ({ uri: absUri(t.filePath)!, name: t.title });

/** Local file URI of the musica cover shown on the lock screen for songs without artwork. */
let fallbackArtwork: string | undefined;

async function loadFallbackArtwork() {
  try {
    const a = Asset.fromModule(nowPlayingFallback);
    await a.downloadAsync();
    fallbackArtwork = a.localUri ?? undefined;
  } catch {
    // Lock screen just shows no artwork.
  }
}

function lockMeta(t: TrackRow) {
  return {
    title: t.title,
    artist: t.artist ?? undefined,
    albumTitle: t.album ?? undefined,
    artworkUrl: absUri(t.artwork) ?? fallbackArtwork,
  };
}

/** Runs structural native mutations one at a time. */
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = structural.then(fn);
  structural = run.catch(() => undefined);
  return run;
}

function ensurePlaylist(): Promise<AudioPlaylist> {
  if (playlist) return Promise.resolve(playlist);
  init ??= (async () => {
    await setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: 'doNotMix',
    });
    await loadFallbackArtwork();
    // Android 13+: media controls in the notification shade need this permission.
    if (Platform.OS === 'android')
      void requestNotificationPermissionsAsync().catch(() => undefined);
    const p = createAudioPlaylist({ updateInterval: 250 });
    p.addListener('playlistStatusUpdate', onStatus);
    p.addListener('trackChanged', () => syncIndex());
    AppState.addEventListener('change', (s) => {
      if (s !== 'active') void persist();
    });
    playlist = p;
    return p;
  })().finally(() => {
    init = null;
  });
  return init;
}

function nativeLoop(repeat: RepeatMode, queueLen: number) {
  if (repeat === 'one') return 'single' as const;
  // Native "all" only works when the whole queue is in the window.
  if (repeat === 'all' && winStart === 0 && winLen === queueLen) return 'all' as const;
  return 'none' as const;
}

/** True when the native list matches the window we think it holds. */
const inSync = () => !!playlist && playlist.trackCount === winLen;

/** Rebuilds the native window around `index`. Interrupts playback briefly — used for structural changes. */
function rebuild(index: number, opts: { play: boolean; position?: number }) {
  return serial(() => rebuildImpl(index, opts));
}

async function rebuildImpl(index: number, opts: { play: boolean; position?: number }) {
  const p = await ensurePlaylist();
  const { queue, repeat } = get();
  if (!queue.length) {
    p.clear();
    p.clearLockScreenControls();
    winStart = winLen = 0;
    return;
  }
  const idx = Math.max(0, Math.min(index, queue.length - 1));
  winStart = Math.max(0, idx - BEHIND);
  const end = Math.min(queue.length, idx + AHEAD + 1);
  winLen = end - winStart;
  p.clear();
  for (let i = winStart; i < end; i++) p.add(source(queue[i]!));
  p.loop = nativeLoop(repeat, queue.length);
  p.skipTo(idx - winStart);
  set({ index: idx, position: opts.position ?? 0, duration: queue[idx]!.duration });
  startTracking(queue[idx]!, opts.position ?? 0);
  if (opts.position) await p.seekTo(opts.position);
  p.setActiveForLockScreen(true, lockMeta(queue[idx]!), {
    showNextTrack: true,
    showPreviousTrack: true,
    showSeekForward: false,
    showSeekBackward: false,
  });
  if (opts.play) p.play();
  persistSoon();
}

/** Appends upcoming queue items to the native window when nearing its end. */
function refill() {
  const p = playlist;
  if (!p || !inSync()) return;
  const { queue, index, repeat } = get();
  const winEnd = winStart + winLen;
  if (winEnd - index - 1 > REFILL_AT || winEnd >= queue.length) return;
  const end = Math.min(queue.length, index + AHEAD + 1);
  for (let i = winEnd; i < end; i++) p.add(source(queue[i]!));
  winLen = end - winStart;
  p.loop = nativeLoop(repeat, queue.length);
}

// ---------- Play counting ----------

function startTracking(t: TrackRow, position = 0) {
  finishTracking();
  tracker = new PlayTracker(t.id, t.duration);
  tracker.sample(position, false);
  lastPos = position;
}

function finishTracking() {
  const t = tracker;
  tracker = null;
  const event = t && trackerEvents.get(t);
  if (t?.counted && t.completed && event)
    void event.then(async (id) => markPlayCompleted(await openDb(), id)).catch(() => undefined);
}

// ---------- Native events ----------

/** Maps the live native index to the queue and handles a track change if it moved. */
function syncIndex() {
  const p = playlist;
  if (!p || !inSync()) return;
  const index = winStart + p.currentIndex;
  const state = get();
  const t = state.queue[index];
  if (!t || index === state.index) return;
  set({ index, position: 0, duration: t.duration });
  startTracking(t);
  p.updateLockScreenMetadata(lockMeta(t));
  refill();
  persistSoon();
}

function onStatus(s: AudioPlaylistStatus) {
  syncIndex();
  const state = get();
  const t = currentTrack(state);
  // Ignore samples that belong to a different item than the current one (stale event).
  const valid = !!t && inSync() && winStart + s.currentIndex === state.index;
  const wasPlaying = state.playing;
  set({
    playing: s.playing,
    buffering: s.isBuffering,
    ...(valid
      ? { position: s.currentTime, duration: s.duration > 0 ? s.duration : state.duration }
      : {}),
  });
  if (wasPlaying && !s.playing) persistSoon();
  if (!valid || !t) return;

  if (s.duration > 0 && t.duration <= 0) {
    t.duration = s.duration;
    void openDb().then((db) => updateDuration(db, t.id, s.duration));
  }
  // A native loop (repeat one / single-item repeat all) jumps back to 0 without a track change.
  if (s.playing && s.currentTime + 2 < lastPos && lastPos > s.duration - 3 && s.currentTime < 2)
    startTracking(t, s.currentTime);
  lastPos = s.currentTime;

  const tr = tracker;
  if (tr && tr.trackId === t.id && tr.sample(s.currentTime, s.playing, s.duration)) {
    const event = openDb().then((db) => recordPlayEvent(db, t.id, false));
    trackerEvents.set(tr, event);
    void event.then(bumpLibrary).catch(() => undefined);
  }

  // End of the native window but more queue (or repeat-all over a windowed queue): continue in JS.
  if (s.didJustFinish && !s.playing && state.repeat !== 'one' && s.currentIndex === winLen - 1) {
    if (state.index < state.queue.length - 1) void rebuild(state.index + 1, { play: true });
    else if (
      state.repeat === 'all' &&
      state.queue.length &&
      nativeLoop('all', state.queue.length) === 'none'
    )
      void rebuild(0, { play: true });
  }
}

// ---------- Public API ----------

export async function playTracks(
  tracks: TrackRow[],
  startIndex = 0,
  opts: { shuffle?: boolean; context?: string | null } = {},
): Promise<void> {
  if (!tracks.length) return;
  const shuffle = opts.shuffle ?? get().shuffle;
  let queue = tracks;
  let index = Math.max(0, Math.min(startIndex, tracks.length - 1));
  if (shuffle) {
    // Start from the tapped track (or a random one for "Shuffle") and shuffle the rest.
    const first =
      opts.shuffle && startIndex === 0 ? Math.floor(Math.random() * tracks.length) : index;
    queue = [tracks[first]!, ...shuffled(tracks.filter((_, i) => i !== first))];
    index = 0;
  }
  set({ queue, original: shuffle ? tracks : null, shuffle, index, context: opts.context ?? null });
  await rebuild(index, { play: true });
}

export async function togglePlay(): Promise<void> {
  if (restoring) await restoring;
  const p = await ensurePlaylist();
  const s = get();
  if (!s.queue.length) return;
  if (p.playing) p.pause();
  else if (!inSync() || p.trackCount === 0)
    await rebuild(s.index, { play: true, position: s.position });
  else {
    // The queue finished: start the current song again instead of doing nothing.
    if (s.duration > 0 && s.position >= s.duration - 1) await seek(0);
    p.play();
  }
}

export async function pause(): Promise<void> {
  playlist?.pause();
}

/** Starts or continues playback (no-op when already playing). */
export async function resume(): Promise<void> {
  if (restoring) await restoring;
  if (get().playing || playlist?.playing) return;
  await togglePlay();
}

export function setShuffle(enabled: boolean): void {
  if (get().shuffle !== enabled) toggleShuffle();
}

export async function next(): Promise<void> {
  const { index, queue, repeat } = get();
  if (!playlist || !queue.length) return;
  if (index >= queue.length - 1) {
    if (repeat === 'all') await rebuild(0, { play: true });
    return;
  }
  if (inSync() && index + 1 < winStart + winLen) playlist.next();
  else await rebuild(index + 1, { play: true });
}

export async function previous(): Promise<void> {
  const { index, position, queue } = get();
  if (!playlist || !queue.length) return;
  if (position > 3 || index === 0) {
    await playlist.seekTo(0);
    return;
  }
  if (inSync() && index - 1 >= winStart) playlist.previous();
  else await rebuild(index - 1, { play: true });
}

export async function seek(seconds: number): Promise<void> {
  set({ position: seconds });
  lastPos = seconds;
  await playlist?.seekTo(seconds);
}

export async function jumpTo(index: number): Promise<void> {
  const { queue } = get();
  if (index < 0 || index >= queue.length) return;
  if (playlist && inSync() && index >= winStart && index < winStart + winLen) {
    playlist.skipTo(index - winStart);
    playlist.play();
  } else await rebuild(index, { play: true });
}

export function setRepeat(repeat: RepeatMode): void {
  set({ repeat });
  if (playlist) playlist.loop = nativeLoop(repeat, get().queue.length);
  persistSoon();
}

export function cycleRepeat(): RepeatMode {
  const order: RepeatMode[] = ['off', 'all', 'one'];
  const nextMode = order[(order.indexOf(get().repeat) + 1) % order.length]!;
  setRepeat(nextMode);
  return nextMode;
}

/** Replaces upcoming native items without touching the current track (no audible gap). */
function replaceUpcoming() {
  void serial(async () => {
    const p = playlist;
    const { queue, index, repeat } = get();
    if (!p) return;
    if (!inSync()) {
      const s = get();
      await rebuildImpl(index, { play: s.playing, position: s.position });
      return;
    }
    const cur = index - winStart;
    for (let i = winLen - 1; i > cur; i--) p.remove(i);
    const end = Math.min(queue.length, index + AHEAD + 1);
    for (let i = index + 1; i < end; i++) p.add(source(queue[i]!));
    winLen = cur + 1 + (end - index - 1);
    p.loop = nativeLoop(repeat, queue.length);
    persistSoon();
  });
}

/** Rebuild that keeps the current position and play state (e.g. history changed). */
const rebuildInPlace = (index: number) =>
  rebuild(index, { play: get().playing, position: get().position });

const removeOne = <T>(arr: T[], item: T) => {
  const i = arr.indexOf(item);
  return i < 0 ? arr : [...arr.slice(0, i), ...arr.slice(i + 1)];
};

export function toggleShuffle(): boolean {
  const { shuffle, queue, index, original } = get();
  if (!shuffle) {
    set({ shuffle: true, original: queue, queue: shuffleUpcoming(queue, index) });
    replaceUpcoming();
    return true;
  }
  // History before the current item changes, so the native window is rebuilt (position kept).
  const restored = unshuffle(original ?? queue, queue[index], (t) => t.id);
  set({ shuffle: false, original: null, queue: restored.queue, index: restored.index });
  void rebuildInPlace(restored.index);
  return false;
}

export function playNext(tracks: TrackRow[]): void {
  if (!tracks.length) return;
  const { queue, index, original } = get();
  if (!queue.length) {
    void playTracks(tracks, 0, { shuffle: false });
    return;
  }
  set({
    queue: insertAt(queue, index + 1, tracks),
    original: original ? [...original, ...tracks] : null,
  });
  replaceUpcoming();
}

export function addToQueue(tracks: TrackRow[]): void {
  if (!tracks.length) return;
  const { queue, original } = get();
  if (!queue.length) {
    void playTracks(tracks, 0, { shuffle: false });
    return;
  }
  set({ queue: [...queue, ...tracks], original: original ? [...original, ...tracks] : null });
  refill();
  if (playlist) playlist.loop = nativeLoop(get().repeat, get().queue.length);
  persistSoon();
}

export function removeFromQueue(at: number): void {
  const { queue, index, original } = get();
  const item = queue[at];
  if (!item) return;
  if (queue.length === 1) return clearQueue();
  const r = removeAt(queue, index, at);
  set({ queue: r.queue, index: r.index, original: original ? removeOne(original, item) : null });
  if (at > index) replaceUpcoming();
  // Removing the current item or history shifts what's playing / native history: rebuild.
  else if (at === index) void rebuild(r.index, { play: get().playing });
  else void rebuildInPlace(r.index);
}

export function moveInQueue(from: number, to: number): void {
  const { queue, index } = get();
  const r = moveItem(queue, index, from, to);
  set({ queue: r.queue, index: r.index });
  if (from > index && to > index) replaceUpcoming();
  else void rebuildInPlace(r.index);
}

export function clearQueue(): void {
  playlist?.pause();
  playlist?.clear();
  playlist?.clearLockScreenControls();
  winStart = winLen = 0;
  finishTracking();
  set({
    queue: [],
    original: null,
    index: 0,
    playing: false,
    position: 0,
    duration: 0,
    context: null,
  });
  persistSoon();
}

/** Re-reads queue rows from the DB after metadata edits or deletions. */
export async function refreshQueue(): Promise<void> {
  const { queue, original, index } = get();
  if (!queue.length) return;
  const db = await openDb();
  const fresh = new Map(
    (await getTracksByIds(db, [...new Set(queue.map((t) => t.id))])).map((t) => [t.id, t]),
  );
  const keep = (list: TrackRow[]) =>
    list.filter((t) => fresh.has(t.id)).map((t) => fresh.get(t.id)!);
  const q = keep(queue);
  const removedBefore = queue.slice(0, index).filter((t) => !fresh.has(t.id)).length;
  const cur = queue[index];
  set({ queue: q, original: original ? keep(original) : null });
  if (!q.length) return clearQueue();
  if (cur && !fresh.has(cur.id)) {
    // Current track was deleted: continue with the item that followed it.
    await rebuild(Math.min(index - removedBefore, q.length - 1), { play: get().playing });
  } else if (q.length !== queue.length) {
    set({ index: index - removedBefore });
    await rebuildInPlace(index - removedBefore);
  } else if (cur) {
    playlist?.updateLockScreenMetadata(lockMeta(fresh.get(cur.id)!));
  }
}

// ---------- Persistence ----------

interface Saved {
  ids: number[];
  originalIds: number[] | null;
  index: number;
  position: number;
  shuffle: boolean;
  repeat: RepeatMode;
  context: string | null;
}

/** Throttled save: at most one pending write; repeated calls don't postpone it. */
function persistSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = undefined;
    void persist();
  }, 1500);
}

async function persist() {
  const s = get();
  const db = await openDb();
  const saved: Saved = {
    ids: s.queue.map((t) => t.id),
    originalIds: s.original?.map((t) => t.id) ?? null,
    index: s.index,
    position: s.position,
    shuffle: s.shuffle,
    repeat: s.repeat,
    context: s.context,
  };
  await setSetting(db, 'player.queue', saved).catch(() => undefined);
}

// Save progress periodically while playing.
setInterval(() => {
  if (get().playing) persistSoon();
}, 15_000);

/** Restores the last queue (paused) once per JS runtime (app start, or Android Auto boot). */
export function restoreQueue(): Promise<void> {
  if (restored) return restoring ?? Promise.resolve();
  restored = true;
  restoring = (async () => {
    // Something already started playing (e.g. from the car) — don't replace it.
    if (get().queue.length) return;
    const db = await openDb();
    const saved = await getSetting<Saved | null>(db, 'player.queue', null);
    if (!saved?.ids.length) return;
    const queue = await getTracksByIds(db, saved.ids);
    if (!queue.length) return;
    const original = saved.originalIds ? await getTracksByIds(db, saved.originalIds) : null;
    if (get().queue.length) return;
    const curId = saved.ids[saved.index];
    const index = Math.max(
      0,
      queue.findIndex((t) => t.id === curId),
    );
    set({
      queue,
      original,
      index,
      shuffle: saved.shuffle,
      repeat: saved.repeat,
      context: saved.context,
      position: saved.position,
      duration: queue[index]!.duration,
    });
    await rebuild(index, { play: false, position: saved.position });
  })().finally(() => {
    restoring = null;
  });
  return restoring;
}
