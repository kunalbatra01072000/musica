import { openDb } from '../db/client';
import {
  jumpTo,
  next,
  pause,
  playTracks,
  previous,
  restoreQueue,
  resume,
  seek,
  setRepeat,
  setShuffle,
} from '../player/engine';
import { type PlayerState, usePlayer } from '../player/store';
import { useLibraryVersion } from '../store/library';
import { type AutoCommand, type AutoRequest, MusicaAuto } from './native';
import {
  childrenOf,
  itemFor,
  pageOf,
  type PlayRequest,
  resolvePlay,
  resolveVoice,
  searchItems,
} from './tree';

/** Queue items mirrored to the car around the current one. */
const BEHIND = 10;
const AHEAD = 40;

function snapshot(s: PlayerState) {
  const start = Math.max(0, s.index - BEHIND);
  const items = s.queue.slice(start, s.index + AHEAD + 1).map((t) => ({
    id: `q:${t.id}`,
    title: t.title,
    artist: t.artist,
    album: t.album,
    artwork: t.artwork,
    duration: t.duration,
  }));
  return {
    items,
    offset: start,
    current: s.index - start,
    playing: s.playing,
    buffering: s.buffering,
    position: s.position,
    repeat: s.repeat,
    shuffle: s.shuffle,
  };
}

async function play(req: PlayRequest | null) {
  if (req) await playTracks(req.tracks, req.index, { shuffle: req.shuffle, context: req.context });
}

export async function handleCommand(cmd: AutoCommand): Promise<void> {
  switch (cmd.type) {
    case 'play':
      return resume();
    case 'pause':
      return pause();
    case 'next':
      return next();
    case 'previous':
      return previous();
    case 'seek':
      return seek(cmd.position);
    case 'jump':
      return jumpTo(cmd.index);
    case 'repeat':
      return setRepeat(cmd.mode);
    case 'shuffle':
      return setShuffle(cmd.enabled);
    case 'playId':
      return play(await resolvePlay(await openDb(), cmd.id));
    case 'playSearch':
      return play(await resolveVoice(await openDb(), cmd.query));
  }
}

export async function handleRequest(req: AutoRequest): Promise<unknown> {
  const db = await openDb();
  switch (req.kind) {
    case 'children':
      return childrenOf(db, req.id ?? '', Date.now(), pageOf(req.page, req.pageSize));
    case 'item':
      return itemFor(db, req.id ?? '');
    case 'search':
      return searchItems(db, req.query ?? '');
  }
}

function start() {
  const auto = MusicaAuto;
  if (!auto) return;

  // When Android Auto starts the app without UI, this restores the last queue.
  void restoreQueue().catch(() => undefined);

  auto.addListener('onCommand', (cmd) => {
    handleCommand(cmd).catch((e) => console.warn('[auto] command failed', cmd.type, e));
  });
  auto.addListener('onRequest', (req) => {
    handleRequest(req)
      .then((data) => auto.respond(req.requestId, JSON.stringify(data ?? [])))
      .catch((e) => {
        console.warn('[auto] request failed', req.kind, e);
        auto.respond(req.requestId, req.kind === 'item' ? 'null' : '[]');
      });
  });

  // Push now-playing state: immediately on meaningful changes, and to correct position drift.
  let last = { key: '', position: 0, at: 0, playing: false };
  const push = (s: PlayerState, force = false) => {
    const key = [
      s.queue.length,
      s.queue[s.index]?.id,
      s.index,
      s.playing,
      s.buffering,
      s.repeat,
      s.shuffle,
      s.duration,
    ].join('|');
    const expected = last.position + (last.playing ? (Date.now() - last.at) / 1000 : 0);
    if (!force && key === last.key && Math.abs(expected - s.position) < 2) return;
    last = { key, position: s.position, at: Date.now(), playing: s.playing };
    auto.setState(JSON.stringify(snapshot(s)));
  };
  usePlayer.subscribe((s) => push(s));
  push(usePlayer.getState(), true);

  // Refresh the car's lists after library edits (debounced).
  let timer: ReturnType<typeof setTimeout> | undefined;
  useLibraryVersion.subscribe((s, prev) => {
    // Lyrics don't change what the car lists (plays do: On Repeat, Rewind).
    if (s.library === prev.library && s.plays === prev.plays) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => auto.notifyLibraryChanged(), 1000);
  });
}

start();
