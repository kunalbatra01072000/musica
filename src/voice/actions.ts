import { listTracksFor } from '../auto/tree';
import { openDb } from '../db/client';
import { artistTracks, getTracksByIds, setFavorite, type TrackRow } from '../db/repos/library';
import { moodById } from '../mood/moods';
import { collectionFromKey, genreCollection } from '../playlists/collections';
import {
  addToQueue,
  next,
  pause,
  playNext,
  playTracks,
  previous,
  refreshQueue,
  resume,
  seek,
  setRepeat,
  setShuffle,
  skipBy,
} from '../player/engine';
import { currentTrack, usePlayer } from '../player/store';
import { shufflePlay, startRadio } from '../radio/start';
import { bumpLibrary } from '../store/library';
import type { VoiceCommand } from './grammar';
import { decide, type Entity, rank, voiceIndex, type VoiceIndex } from './resolve';
import type { VoiceOption, VoiceResult } from './store';

/**
 * Carries out a voice command with musica's own functions. Everything here is quick and
 * reversible (play, queue, shuffle, love), so nothing asks for confirmation; replacing the queue
 * comes with Undo.
 */

export type Outcome =
  | { kind: 'done'; result: VoiceResult }
  | { kind: 'choose'; prompt: string; options: VoiceOption[] }
  | { kind: 'error'; message: string };

const done = (result: VoiceResult): Outcome => ({ kind: 'done', result });
const fail = (message: string): Outcome => ({ kind: 'error', message });

/** Undo for anything that replaces the queue: the old queue, song and position come back. */
function snapshotUndo(): (() => void) | undefined {
  const s = usePlayer.getState();
  if (!s.queue.length) return undefined;
  const { queue, index, position, playing, context } = s;
  return () => {
    void playTracks(queue, index, { shuffle: false, context, position }).then(() => {
      if (!playing) void pause();
    });
  };
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Songs an entity plays, with a name for "Playing from". */
async function tracksOf(e: Entity): Promise<{ tracks: TrackRow[]; name: string }> {
  const db = await openDb();
  switch (e.kind) {
    case 'song':
    case 'remix':
      return { tracks: await getTracksByIds(db, [e.id]), name: e.name };
    case 'album':
      return listTracksFor(db, `album:${e.id}`);
    case 'artist':
      return listTracksFor(db, `artist:${e.id}`);
    case 'playlist':
      return listTracksFor(db, `pl:${e.id}`);
    case 'genre': {
      const c = genreCollection(e.name);
      return listTracksFor(db, `col:${c.key}`);
    }
  }
}

const ICONS: Record<Entity['kind'], VoiceResult['icon']> = {
  song: 'musical-note',
  remix: 'color-wand',
  album: 'disc',
  artist: 'person',
  playlist: 'list',
  genre: 'pricetag',
};

const describe = (e: Entity) =>
  ({
    song: e.artist,
    remix: 'Remix',
    album: e.artist ? `Album · ${e.artist}` : 'Album',
    artist: 'Artist',
    playlist: 'Playlist',
    genre: 'Genre',
  })[e.kind];

/** Plays (or queues) what was asked for. */
async function playEntity(
  e: Entity,
  cmd: Extract<VoiceCommand, { intent: 'play' }>,
): Promise<Outcome> {
  const { tracks, name } = await tracksOf(e);
  if (!tracks.length) return fail(`“${e.name}” has no songs`);
  const artwork = tracks.find((t) => t.artwork)?.artwork ?? null;
  if (cmd.at === 'next' || cmd.at === 'end') {
    const songs = cmd.shuffle ? [...tracks].sort(() => Math.random() - 0.5) : tracks;
    (cmd.at === 'next' ? playNext : addToQueue)(songs);
    return done({
      title: e.name,
      subtitle: cmd.at === 'next' ? `Plays next${songs.length > 1 ? ` · ${plural(songs.length, 'song')}` : ''}` : `Added to the queue${songs.length > 1 ? ` · ${plural(songs.length, 'song')}` : ''}`,
      icon: cmd.at === 'next' ? 'return-down-forward' : 'list',
      artwork,
    });
  }
  const undo = snapshotUndo();
  const t0 = tracks[0]!;
  if (e.kind === 'song') {
    // A song keeps going with songs that sound like it, like a radio.
    await startRadio({ title: t0.title, seedTracks: [t0] });
  } else if (e.kind === 'remix') {
    await playTracks(tracks, 0, { shuffle: false, context: name });
  } else if (cmd.shuffle || e.kind === 'artist' || e.kind === 'genre') {
    await shufflePlay(tracks, name);
  } else {
    await playTracks(tracks, 0, { shuffle: false, context: name });
  }
  return done({
    title: e.name,
    subtitle: describe(e) ?? null,
    icon: cmd.shuffle ? 'shuffle' : ICONS[e.kind],
    artwork,
    undo,
  });
}

function optionFor(e: Entity, cmd: Extract<VoiceCommand, { intent: 'play' }>, after: (o: Outcome) => void): VoiceOption {
  return {
    title: e.name,
    subtitle: describe(e) ?? null,
    icon: ICONS[e.kind],
    run: async () => after(await playEntity(e, cmd)),
  };
}

/**
 * Resolves a "play …" against the library: the kinds asked for first, then anything with that
 * name, then the whole phrase ("Stand by Me" isn't "Stand" by "Me").
 */
async function play(
  index: VoiceIndex,
  cmd: Extract<VoiceCommand, { intent: 'play' }>,
  after: (o: Outcome) => void,
  sure?: number,
): Promise<Outcome> {
  const tries: [string, typeof cmd.kinds, string | undefined][] = [[cmd.query, cmd.kinds, cmd.by]];
  if (cmd.whole) tries.push([cmd.whole, 'any', undefined]);
  if (cmd.kinds !== 'any') tries.push([cmd.query, 'any', undefined]);
  for (const [q, kinds, by] of tries) {
    const d = decide(rank(index, q, kinds, by), sure);
    if (d.kind === 'match') return playEntity(d.entity, cmd);
    if (d.kind === 'choose')
      return {
        kind: 'choose',
        prompt: `Which “${q}”?`,
        options: d.options.map((c) => optionFor(c.entity, cmd, after)),
      };
  }
  return fail(`Couldn’t find “${cmd.whole ?? cmd.query}” in your library`);
}

/** Runs a parsed command. `after` receives the outcome of a choice made later on the card. */
export async function runCommand(cmd: VoiceCommand, after: (o: Outcome) => void): Promise<Outcome> {
  const player = usePlayer.getState();
  const now = currentTrack(player);
  const needsQueue = () => fail('Nothing is playing');
  switch (cmd.intent) {
    case 'play':
      return play(await voiceIndex(await openDb()), cmd, after);
    case 'unknown': {
      // Just a name ("Kesariya"): play it if it clearly matches something.
      if (!cmd.text) return fail('Didn’t catch that');
      const o = await play(await voiceIndex(await openDb()), { intent: 'play', query: cmd.text, kinds: 'any' }, after, 0.9);
      return o.kind === 'error' ? fail(`Didn’t understand “${cmd.text}”. Try “play …”`) : o;
    }
    case 'mood': {
      const mood = moodById(cmd.mood)!;
      const { tracks } = await listTracksFor(await openDb(), `col:mood-${mood.id}`);
      if (!tracks.length) return fail(`No songs fit “${mood.title}” yet`);
      const undo = snapshotUndo();
      await playTracks(tracks, 0, { shuffle: true, context: mood.title });
      return done({ title: mood.title, subtitle: mood.subtitle, icon: mood.icon, undo });
    }
    case 'collection': {
      const c = collectionFromKey(cmd.key);
      const { tracks, name, shuffle } = await listTracksFor(await openDb(), `col:${cmd.key}`);
      if (!c || !tracks.length) return fail(`No songs in “${c?.title ?? cmd.key}” yet`);
      const undo = snapshotUndo();
      await playTracks(tracks, 0, { shuffle: !!shuffle || !!c.daily, context: name });
      return done({ title: c.title, subtitle: c.subtitle, icon: c.icon as VoiceResult['icon'], artwork: tracks.find((t) => t.artwork)?.artwork, undo });
    }
    case 'shuffleAll': {
      const { tracks } = await listTracksFor(await openDb(), 'shuffle');
      if (!tracks.length) return fail('Your library is empty');
      const undo = snapshotUndo();
      await shufflePlay(tracks, 'All songs');
      return done({ title: 'Shuffling all songs', subtitle: plural(tracks.length, 'song'), icon: 'shuffle', undo });
    }
    case 'radio': {
      const undo = snapshotUndo();
      if (!cmd.query) {
        if (!now) return needsQueue();
        await startRadio({ title: now.title, seedTracks: [now] });
        return done({ title: `${now.title} Radio`, subtitle: 'Songs like this one', icon: 'radio', artwork: now.artwork, undo });
      }
      const index = await voiceIndex(await openDb());
      const d = decide(rank(index, cmd.query, ['artist', 'song', 'album']));
      if (d.kind !== 'match') return fail(`Couldn’t find “${cmd.query}” for a radio`);
      const e = d.entity;
      const { tracks } = e.kind === 'artist' ? { tracks: await artistTracks(await openDb(), e.id) } : await tracksOf(e);
      if (!tracks.length) return fail(`“${e.name}” has no songs`);
      if (e.kind === 'artist') await startRadio({ title: e.name, seedTracks: tracks.slice(0, 12), artistId: e.id, lead: 1 });
      else await startRadio({ title: e.name, seedTracks: tracks, lead: 1 });
      return done({ title: `${e.name} Radio`, subtitle: e.kind === 'artist' ? `Only ${e.name}` : 'Songs that sound alike', icon: 'radio', artwork: tracks.find((t) => t.artwork)?.artwork, undo });
    }
    case 'pause':
      if (!player.queue.length) return needsQueue();
      await pause();
      return done({ title: 'Paused', subtitle: now?.title, icon: 'pause', artwork: now?.artwork });
    case 'resume':
      if (!player.queue.length) return needsQueue();
      await resume();
      return done({ title: now?.title ?? 'Playing', subtitle: now?.artist, icon: 'play', artwork: now?.artwork });
    case 'next': {
      if (!player.queue.length) return needsQueue();
      const up = player.queue[player.index + 1];
      await next();
      if (!up) return done({ title: 'End of the queue', icon: 'play-skip-forward' });
      return done({ title: up.title, subtitle: up.artist, icon: 'play-skip-forward', artwork: up.artwork });
    }
    case 'previous': {
      if (!player.queue.length) return needsQueue();
      const back = player.position <= 3 ? player.queue[player.index - 1] : now;
      await previous();
      return done({ title: back?.title ?? 'Previous', subtitle: back?.artist, icon: 'play-skip-back', artwork: back?.artwork });
    }
    case 'restart':
      if (!now) return needsQueue();
      await seek(0);
      await resume();
      return done({ title: now.title, subtitle: 'From the start', icon: 'refresh', artwork: now.artwork });
    case 'seek':
      if (!now) return needsQueue();
      await skipBy(cmd.by);
      return done({
        title: cmd.by > 0 ? `Forward ${Math.abs(cmd.by)} s` : `Back ${Math.abs(cmd.by)} s`,
        subtitle: now.title,
        icon: cmd.by > 0 ? 'play-forward' : 'play-back',
      });
    case 'shuffle':
      if (!player.queue.length) return needsQueue();
      setShuffle(cmd.on);
      return done({ title: cmd.on ? 'Shuffle on' : 'Shuffle off', icon: 'shuffle' });
    case 'repeat':
      setRepeat(cmd.mode);
      return done({
        title: cmd.mode === 'off' ? 'Repeat off' : cmd.mode === 'one' ? 'Repeating this song' : 'Repeating the queue',
        icon: cmd.mode === 'one' ? 'repeat' : 'repeat',
      });
    case 'love': {
      if (!now) return needsQueue();
      await setFavorite(await openDb(), [now.id], cmd.on);
      bumpLibrary();
      void refreshQueue();
      return done({ title: cmd.on ? 'Loved' : 'Removed from Loved', subtitle: now.title, icon: cmd.on ? 'heart' : 'heart-dislike', artwork: now.artwork });
    }
    case 'nowPlaying':
      if (!now) return needsQueue();
      return done({ title: now.title, subtitle: [now.artist, now.album].filter(Boolean).join(' · '), icon: 'musical-note', artwork: now.artwork });
    case 'help':
      return done({
        title: 'Try saying',
        subtitle: '“Play Kesariya” · “Arijit ke gaane chalao” · “Play my gym playlist” · “Something chill” · “Next” · “Start radio”',
        icon: 'mic',
      });
  }
}
