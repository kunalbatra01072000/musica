import { Asset } from 'expo-asset';
import {
  type AudioPlayer,
  type AudioPlaylist,
  type AudioPlaylistStatus,
  createAudioPlayer,
  createAudioPlaylist,
  requestNotificationPermissionsAsync,
} from 'expo-audio';
import { AppState, Platform } from 'react-native';

import nowPlayingFallback from '../../assets/now-playing.jpg';
import { openDb } from '../db/client';
import {
  finishPlayEvent,
  getTracksByIds,
  recordPlayEvent,
  saveResumePosition,
  type TrackRow,
  updateDuration,
} from '../db/repos/library';
import { getSetting, setSetting } from '../db/repos/settings';
import { openSource } from '../lib/device';
import { absUri } from '../lib/paths';
import { bumpPlays } from '../store/library';
import { toast } from '../store/toast';
import { type Chapter, chapterAt, readChapters } from '../tags/chapters';
import type { AudioFormat } from '../tags/types';
import { fadeGains, shouldCrossfade } from './crossfade';
import {
  insertAt,
  move as moveItem,
  PlayTracker,
  removeAt,
  shuffled,
  shuffleUpcoming,
  unshuffle,
} from './queue';
import { applyPlaybackSession } from './session';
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
/** Track the play tracker belongs to (for long-form resume points). */
let tracked: TrackRow | null = null;
/** Whether the lock screen currently shows ±seek buttons (long-form). */
let lockLongForm = false;
/**
 * Lock screen controls are on. On Android every setActiveForLockScreen makes expo-audio release its
 * Media3 session and build a new one (asynchronously, on the main thread); doing that while the
 * native list is being replaced crashed Media3 ("Invalid PlayerInfo update"). So it's called only
 * to switch the controls on or change their options; otherwise only the metadata is updated.
 */
let lockActive = false;
const chapterCache = new Map<number, Chapter[]>();
let prefsLoaded: Promise<void> | null = null;

const set = (p: Partial<PlayerState>) => usePlayer.setState(p);
const get = () => usePlayer.getState();

const source = (t: TrackRow) => ({ uri: absUri(t.filePath)!, name: t.title });

/** Local file URI of the musica cover shown on the lock screen for songs without artwork. */
let fallbackArtwork: string | undefined;

async function loadFallbackArtwork() {
  try {
    const a = Asset.fromModule(nowPlayingFallback);
    await a.downloadAsync();
    // Android hands artworkUrl to java.net.URL: a bundled resource name (release builds) isn't one.
    const uri = a.localUri ?? undefined;
    fallbackArtwork = uri && /^[a-z][a-z0-9+.-]*:\/\//i.test(uri) ? uri : undefined;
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

/**
 * Shows the track on the lock screen. A bad artwork URL must never stop playback (the native side
 * throws on it), so it falls back to no artwork.
 */
function lockScreen(p: AudioPlaylist, t: TrackRow, activate: boolean) {
  const meta = lockMeta(t);
  const show = (m: typeof meta) => {
    if (activate) {
      p.setActiveForLockScreen(true, m, lockOptions(lockLongForm));
      lockActive = true;
    } else p.updateLockScreenMetadata(m);
  };
  try {
    show(meta);
  } catch {
    try {
      show({ ...meta, artworkUrl: undefined });
    } catch {
      // No lock screen controls; playback goes on.
    }
  }
}

const lockOptions = (longForm: boolean) => ({
  showNextTrack: true,
  showPreviousTrack: true,
  showSeekForward: longForm,
  showSeekBackward: longForm,
});

const clock = (s: number) => {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(Math.floor(s % 60)).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};

/** Where a long-form track should continue from (0 = start). */
function resumePoint(t: TrackRow): number {
  const r = t.resumePosition ?? 0;
  if (!t.longForm || r < 5) return 0;
  if (t.duration > 0 && r >= t.duration - 15) return 0;
  return r;
}

function loadPrefs(): Promise<void> {
  prefsLoaded ??= (async () => {
    const db = await openDb();
    const rate = await getSetting(db, 'player.rate', 1);
    const crossfade = await getSetting(db, 'player.crossfade', 0);
    const smartShuffle = await getSetting(db, 'player.smartShuffle', true);
    const autoplay = await getSetting(db, 'player.autoplay', true);
    set({ rate, crossfade, smartShuffle, autoplay });
  })().catch(() => undefined);
  return prefsLoaded;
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
    await loadPrefs();
    await applyPlaybackSession();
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
  cancelFade();
  const { queue, repeat } = get();
  if (!queue.length) {
    p.clear();
    p.clearLockScreenControls();
    lockActive = false;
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
  const t = queue[idx]!;
  const resumed = opts.position === undefined ? resumePoint(t) : 0;
  const position = opts.position ?? resumed;
  set({ index: idx, position, duration: t.duration });
  startTracking(t, position);
  if (position) await p.seekTo(position);
  const activate = !lockActive || !!t.longForm !== lockLongForm;
  lockLongForm = !!t.longForm;
  lockScreen(p, t, activate);
  onTrackStart(t);
  if (resumed) toast(`Resuming at ${clock(resumed)}`, 'play-circle');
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
  tracked = t;
  lastPos = position;
}

function finishTracking() {
  const t = tracker;
  const row = tracked;
  tracker = null;
  tracked = null;
  const event = t && trackerEvents.get(t);
  if (t?.counted && event) {
    const { listened, completed } = t;
    void event
      .then(async (id) => finishPlayEvent(await openDb(), id, listened, completed))
      .catch(() => undefined);
  }
  if (row?.longForm) rememberPosition(row, lastPos);
}

/** Saves (or clears, near the end) where a long-form track was left. */
function rememberPosition(row: TrackRow, position: number) {
  const finished = row.duration > 0 && position >= row.duration - 30;
  const value = finished || position < 5 ? null : Math.round(position);
  if ((row.resumePosition ?? null) === value) return;
  row.resumePosition = value;
  void openDb()
    .then((db) => saveResumePosition(db, row.id, value))
    .catch(() => undefined);
}

// ---------- Per-track setup (speed, chapters) ----------

function applyRate(t: TrackRow | undefined) {
  const p = playlist;
  if (!p) return;
  const want = t?.longForm ? get().rate : 1;
  // Only touch the native rate when it changes, so plain music playback is never affected.
  if (Math.abs(p.playbackRate - want) > 0.001) p.playbackRate = want;
}

async function loadChapters(t: TrackRow) {
  let chapters: Chapter[] = [];
  try {
    const src = openSource(absUri(t.filePath)!);
    try {
      chapters = await readChapters(src, t.format as AudioFormat);
    } finally {
      src.close();
    }
  } catch {
    chapters = [];
  }
  chapterCache.set(t.id, chapters);
  if (currentTrack(get())?.id === t.id) set({ chapters });
}

function onTrackStart(t: TrackRow) {
  applyRate(t);
  set({ chapters: chapterCache.get(t.id) ?? [] });
  if (t.longForm && !chapterCache.has(t.id)) void loadChapters(t);
}

// ---------- Crossfade ----------

/** A second player that plays the end of the outgoing track while the playlist fades in the next. */
let fade: { tail: AudioPlayer; timer?: ReturnType<typeof setInterval>; startedAt: number } | null = null;
let prep: { trackId: number; tail: AudioPlayer } | null = null;
/** Playback level: 1, or lower while the voice assistant listens. */
let duck = 1;
/** The sleep timer's fade-out (1 until it starts fading). */
let sleepGain = 1;
/** Volume levelling for the playing song (1 when off). */
let trackGain = 1;
/** What the player's volume should be when no crossfade is running. */
const level = () => duck * sleepGain * trackGain;

function applyLevel() {
  if (playlist && !fade) playlist.volume = level();
}

function releaseTail(tail: AudioPlayer) {
  try {
    tail.pause();
    tail.remove();
  } catch {
    // already released
  }
}

function cancelFade() {
  if (prep) releaseTail(prep.tail);
  prep = null;
  if (fade) {
    if (fade.timer) clearInterval(fade.timer);
    releaseTail(fade.tail);
    fade = null;
  }
  if (playlist && playlist.volume !== level()) playlist.volume = level();
}

function checkCrossfade(s: AudioPlaylistStatus, state: PlayerState) {
  const secs = state.crossfade;
  if (!secs || fade || !s.playing || s.duration <= 0 || !playlist) return;
  const cur = state.queue[state.index];
  const nxt = state.queue[state.index + 1];
  const nextInWindow = state.index + 1 < winStart + winLen;
  if (!cur || !nxt || state.repeat === 'one' || !nextInWindow || !shouldCrossfade(cur, nxt, secs)) {
    if (prep) cancelFade();
    return;
  }
  const remaining = s.duration - s.currentTime;
  if (remaining > secs + 5) {
    if (prep && prep.trackId !== cur.id) cancelFade();
    return;
  }
  if (!prep || prep.trackId !== cur.id) {
    if (prep) releaseTail(prep.tail);
    // Load the outgoing track a few seconds early so the handover is instant.
    const tail = createAudioPlayer(source(cur), {
      updateInterval: 1000,
      keepAudioSessionActive: true,
      // Audio only: AirPlay must use buffered audio, not AirPlay Video (see expo-audio patch).
      allowsExternalPlayback: false,
    });
    tail.volume = level();
    void tail.seekTo(Math.max(0, s.duration - secs)).catch(() => undefined);
    prep = { trackId: cur.id, tail };
  }
  if (remaining <= secs) void startFade(remaining);
}

async function startFade(remaining: number) {
  const p = playlist;
  const pr = prep;
  if (!p || !pr) return;
  prep = null;
  const tail = pr.tail;
  const current: NonNullable<typeof fade> = { tail, startedAt: Date.now() };
  fade = current;
  try {
    await tail.seekTo(p.currentTime + 0.05);
  } catch {
    // keep going from wherever the tail is
  }
  if (fade !== current) return; // cancelled while seeking
  tail.play();
  p.volume = 0;
  p.next();
  const ms = Math.max(500, remaining * 1000);
  const start = Date.now();
  current.startedAt = start;
  current.timer = setInterval(() => {
    const k = (Date.now() - start) / ms;
    const [out, inc] = fadeGains(k);
    tail.volume = out * level();
    if (playlist) playlist.volume = inc * level();
    if (k >= 1 && fade === current) {
      clearInterval(current.timer);
      releaseTail(tail);
      fade = null;
      if (playlist) playlist.volume = level();
    }
  }, 50);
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
  const resumed = resumePoint(t);
  set({ index, position: resumed, duration: t.duration });
  startTracking(t, resumed);
  if (!!t.longForm !== lockLongForm) {
    lockLongForm = !!t.longForm;
    lockScreen(p, t, true);
  } else lockScreen(p, t, false);
  onTrackStart(t);
  if (resumed) {
    void p.seekTo(resumed);
    toast(`Resuming at ${clock(resumed)}`, 'play-circle');
  }
  refill();
  persistSoon();
}

/** Android reports a source error once, with the status (not part of expo-audio's types). */
type StatusWithError = AudioPlaylistStatus & { error?: { message?: string } | string | null };
let lastFailure: { key: string; at: number } | null = null;

/**
 * A song couldn't be played (damaged file, not really audio…): say so and go on with the next one.
 * Exported for tests.
 */
export function onSourceError(nativeIndex: number): void {
  const state = get();
  const at = winStart + nativeIndex;
  const t = state.queue[at];
  if (!t) return;
  // The same failure can arrive with more than one status update.
  const key = `${t.id}:${at}`;
  if (lastFailure?.key === key && Date.now() - lastFailure.at < 3000) return;
  lastFailure = { key, at: Date.now() };
  toast(`Can't play "${t.title}": the file is damaged or isn't audio`, 'alert-circle');
  if (at < state.queue.length - 1) void rebuild(at + 1, { play: true });
  else set({ playing: false });
}

function onStatus(s: AudioPlaylistStatus) {
  if ((s as StatusWithError).error && inSync()) onSourceError(s.currentIndex);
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
  // Paused from the lock screen / headphones mid-fade: stop the outgoing tail too.
  if (fade && !s.playing && !s.isBuffering && Date.now() - fade.startedAt > 1500) cancelFade();
  if (!valid || !t) return;
  checkCrossfade(s, state);

  if (s.duration > 0 && t.duration <= 0) {
    t.duration = s.duration;
    if (!isRecording(t)) void openDb().then((db) => updateDuration(db, t.id, s.duration));
  }
  // A native loop (repeat one / single-item repeat all) jumps back to 0 without a track change.
  if (s.playing && s.currentTime + 2 < lastPos && lastPos > s.duration - 3 && s.currentTime < 2)
    startTracking(t, s.currentTime);
  lastPos = s.currentTime;

  const tr = tracker;
  if (tr && tr.trackId === t.id && !isRecording(t) && tr.sample(s.currentTime, s.playing, s.duration)) {
    const event = openDb().then((db) => recordPlayEvent(db, t.id, false));
    trackerEvents.set(tr, event);
    void event.then(bumpPlays).catch(() => undefined);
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

/** Studio recordings play like songs but have negative ids (see src/studio/recordings.ts). */
export const isRecording = (t: Pick<TrackRow, 'id'>) => t.id < 0;

/** A re-mixed recording got a new file: queued copies switch to it (playback pauses if it's on). */
export async function replaceQueuedRecording(row: TrackRow): Promise<void> {
  const s = get();
  if (!s.queue.some((t) => t.id === row.id)) return;
  const swap = (list: TrackRow[]) => list.map((t) => (t.id === row.id ? row : t));
  set({ queue: swap(s.queue), original: s.original ? swap(s.original) : null });
  // A re-mix keeps playing from the same spot, so the change is heard right away.
  await rebuild(s.index, { play: s.playing, position: s.position });
}

/** A deleted recording leaves the queue. */
export async function removeQueuedRecording(id: number): Promise<void> {
  const s = get();
  if (!s.queue.some((t) => t.id === id)) return;
  const q = s.queue.filter((t) => t.id !== id);
  if (!q.length) return clearQueue();
  const before = s.queue.slice(0, s.index).filter((t) => t.id === id).length;
  const wasCurrent = s.queue[s.index]?.id === id;
  set({ queue: q, original: s.original ? s.original.filter((t) => t.id !== id) : null });
  const index = Math.min(s.index - before, q.length - 1);
  await rebuild(index, { play: s.playing && !wasCurrent, position: wasCurrent ? 0 : s.position });
}

// ---------- Public API ----------

export async function playTracks(
  tracks: TrackRow[],
  startIndex = 0,
  opts: { shuffle?: boolean; context?: string | null; position?: number } = {},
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
  await rebuild(index, { play: true, position: opts.position });
}

export async function togglePlay(): Promise<void> {
  if (restoring) await restoring;
  const p = await ensurePlaylist();
  const s = get();
  if (!s.queue.length) return;
  if (p.playing) {
    cancelFade();
    p.pause();
  } else if (!inSync() || p.trackCount === 0)
    await rebuild(s.index, { play: true, position: s.position });
  else {
    // The queue finished: start the current song again instead of doing nothing.
    if (s.duration > 0 && s.position >= s.duration - 1) await seek(0);
    p.play();
  }
}

/**
 * Plays the current song from `at` seconds, whether it was paused, finished or only restored
 * (no native list yet after a relaunch). Seeking alone doesn't resume.
 */
export async function playCurrentFrom(at: number): Promise<void> {
  if (restoring) await restoring;
  const p = await ensurePlaylist();
  const s = get();
  if (!s.queue.length) return;
  if (!inSync() || p.trackCount === 0) {
    await rebuild(s.index, { play: true, position: at });
    return;
  }
  await seek(at);
  if (!p.playing) p.play();
}

export async function pause(): Promise<void> {
  cancelFade();
  playlist?.pause();
}

/**
 * Puts back the player's audio session (and its AirPlay route) after anything used the
 * microphone: Studio, voice input.
 */
export async function restoreAudioMode(): Promise<void> {
  await applyPlaybackSession().catch(() => undefined);
}

/** Lowers the music (e.g. to 0.2) while the voice assistant listens; 1 puts it back. */
export function duckPlayback(to: number): void {
  duck = to;
  applyLevel();
}

/** The sleep timer's fade: 1 is full volume, 0 silent. */
export function setSleepGain(gain: number): void {
  sleepGain = Math.max(0, Math.min(1, gain));
  applyLevel();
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
  cancelFade();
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
  cancelFade();
  if (position > 3 || index === 0) {
    await playlist.seekTo(0);
    return;
  }
  if (inSync() && index - 1 >= winStart) playlist.previous();
  else await rebuild(index - 1, { play: true });
}

export async function seek(seconds: number): Promise<void> {
  cancelFade();
  set({ position: seconds });
  lastPos = seconds;
  await playlist?.seekTo(seconds);
}

/** Jumps forward/back within the current track (±15/30 s buttons). */
export async function skipBy(delta: number): Promise<void> {
  const { position, duration } = get();
  const max = duration > 0 ? Math.max(0, duration - 1) : position + Math.max(0, delta);
  await seek(Math.max(0, Math.min(position + delta, max)));
}

/** Next/previous chapter; "previous" restarts the current chapter after its first 3 seconds. */
export async function jumpChapter(dir: 1 | -1): Promise<void> {
  const { chapters, position } = get();
  if (!chapters.length) return;
  const i = chapterAt(chapters, position);
  const target =
    dir > 0
      ? chapters[i + 1]
      : i >= 0 && position - chapters[i]!.start > 3
        ? chapters[i]
        : chapters[Math.max(0, i - 1)];
  if (target) await seek(target.start);
}

/** Speed for long-form tracks (music always plays at 1×). */
export function setRate(rate: number): void {
  set({ rate });
  applyRate(currentTrack(get()));
  void openDb()
    .then((db) => setSetting(db, 'player.rate', rate))
    .catch(() => undefined);
}

export function setCrossfade(seconds: number): void {
  set({ crossfade: seconds });
  if (!seconds) cancelFade();
  void openDb()
    .then((db) => setSetting(db, 'player.crossfade', seconds))
    .catch(() => undefined);
}

export function setSmartShuffle(on: boolean): void {
  set({ smartShuffle: on });
  void openDb()
    .then((db) => setSetting(db, 'player.smartShuffle', on))
    .catch(() => undefined);
}

export function setAutoplay(on: boolean): void {
  set({ autoplay: on });
  void openDb()
    .then((db) => setSetting(db, 'player.autoplay', on))
    .catch(() => undefined);
}

/** Loads saved playback preferences (crossfade, speed) for settings screens. */
export const loadPlayerPrefs = loadPrefs;

export async function jumpTo(index: number): Promise<void> {
  const { queue } = get();
  if (index < 0 || index >= queue.length) return;
  cancelFade();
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

/** Removes everything after the playing song; returns what was removed (for Undo). */
export function clearUpcoming(): TrackRow[] {
  const { queue, index, original } = get();
  const removed = queue.slice(index + 1);
  if (!removed.length) return [];
  const kept = queue.slice(0, index + 1);
  const keptIds = new Set(kept.map((t) => t.id));
  set({ queue: kept, original: original ? original.filter((t) => keptIds.has(t.id)) : null });
  replaceUpcoming();
  return removed;
}

export function clearQueue(): void {
  cancelFade();
  playlist?.pause();
  playlist?.clear();
  playlist?.clearLockScreenControls();
  lockActive = false;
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
    chapters: [],
  });
  persistSoon();
}

/** Re-reads queue rows from the DB after metadata edits or deletions. */
export async function refreshQueue(): Promise<void> {
  const { queue, original, index } = get();
  if (!queue.length) return;
  const db = await openDb();
  const fresh = new Map(
    (await getTracksByIds(db, [...new Set(queue.filter((t) => !isRecording(t)).map((t) => t.id))])).map((t) => [
      t.id,
      t,
    ]),
  );
  // Studio recordings aren't library rows; they stay as they are.
  for (const t of queue) if (isRecording(t)) fresh.set(t.id, t);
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
    const row = fresh.get(cur.id)!;
    if (playlist) lockScreen(playlist, row, false);
    // Long-form may have been switched on/off for the current track.
    if (tracked?.id === row.id) tracked = row;
    if (!!row.longForm !== !!cur.longForm) onTrackStart(row);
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
  const cur = currentTrack(s);
  if (cur?.longForm && tracked?.id === cur.id) rememberPosition(cur, s.position);
  // Keep listening time current in case the app is closed mid-song.
  const t = tracker;
  const event = t && trackerEvents.get(t);
  if (t?.counted && event)
    void event
      .then((id) => finishPlayEvent(db, id, t.listened, t.completed))
      .catch(() => undefined);
}

// Save progress periodically while playing. (unref: Node, i.e. tests, needn't wait for it.)
const saveTicker: { unref?: () => void } = setInterval(() => {
  if (get().playing) persistSoon();
}, 15_000);
saveTicker.unref?.();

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
