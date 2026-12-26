import { listTracksFor } from '../auto/tree';
import { openDb } from '../db/client';
import { artistTracks, setFavorite, setRating } from '../db/repos/library';
import { moodById } from '../mood/moods';
import { collectionFromKey } from '../playlists/collections';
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
import { cancelSleep, type SleepMode, startSleep } from '../player/sleep';
import { currentTrack, usePlayer } from '../player/store';
import { shufflePlay, startRadio } from '../radio/start';
import { bumpLibrary } from '../store/library';
import {
  describe,
  done,
  fail,
  ICONS,
  type Outcome,
  pickEntity,
  plural,
  snapshotUndo,
  tracksOf,
} from './find';
import type { VoiceCommand } from './grammar';
import { manage } from './manage';
import { decide, type Entity, rank, voiceIndex } from './resolve';
import type { VoiceResult } from './store';

export type { Outcome } from './find';

/**
 * Carries out a voice command with musica's own functions. Playing, queueing, shuffling and
 * loving are quick and reversible (replacing the queue comes with Undo); long-running, privacy
 * and destructive commands ask first (see manage.ts).
 */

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
    const count = songs.length > 1 ? ` · ${plural(songs.length, 'song')}` : '';
    return done({
      title: e.name,
      subtitle: cmd.at === 'next' ? `Plays next${count}` : `Added to the queue${count}`,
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
    subtitle: describe(e),
    icon: cmd.shuffle ? 'shuffle' : ICONS[e.kind],
    artwork,
    undo,
  });
}

/** Runs a parsed command. `after` receives the outcome of a choice made later on the card. */
export async function runCommand(cmd: VoiceCommand, after: (o: Outcome) => void): Promise<Outcome> {
  const player = usePlayer.getState();
  const now = currentTrack(player);
  const needsQueue = () => fail('Nothing is playing');
  switch (cmd.intent) {
    case 'play':
      return pickEntity(cmd, (e) => playEntity(e, cmd), after);
    case 'unknown': {
      // Just a name ("Kesariya"): play it if it clearly matches something.
      if (!cmd.text) return fail('Didn’t catch that');
      const q = { intent: 'play' as const, query: cmd.text, kinds: 'any' as const };
      const o = await pickEntity(q, (e) => playEntity(e, q), after, { sure: 0.9 });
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
      return done({
        title: c.title,
        subtitle: c.subtitle,
        icon: c.icon as VoiceResult['icon'],
        artwork: tracks.find((t) => t.artwork)?.artwork,
        undo,
      });
    }
    case 'shuffleAll': {
      const { tracks } = await listTracksFor(await openDb(), 'shuffle');
      if (!tracks.length) return fail('Your library is empty');
      const undo = snapshotUndo();
      await shufflePlay(tracks, 'All songs');
      return done({
        title: 'Shuffling all songs',
        subtitle: plural(tracks.length, 'song'),
        icon: 'shuffle',
        undo,
      });
    }
    case 'radio': {
      const undo = snapshotUndo();
      if (!cmd.query) {
        if (!now) return needsQueue();
        await startRadio({ title: now.title, seedTracks: [now] });
        return done({
          title: `${now.title} Radio`,
          subtitle: 'Songs like this one',
          icon: 'radio',
          artwork: now.artwork,
          undo,
        });
      }
      const index = await voiceIndex(await openDb());
      const d = decide(rank(index, cmd.query, ['artist', 'song', 'album']));
      if (d.kind !== 'match') return fail(`Couldn’t find “${cmd.query}” for a radio`);
      const e = d.entity;
      const { tracks } =
        e.kind === 'artist'
          ? { tracks: await artistTracks(await openDb(), e.id) }
          : await tracksOf(e);
      if (!tracks.length) return fail(`“${e.name}” has no songs`);
      if (e.kind === 'artist')
        await startRadio({
          title: e.name,
          seedTracks: tracks.slice(0, 12),
          artistId: e.id,
          lead: 1,
        });
      else await startRadio({ title: e.name, seedTracks: tracks, lead: 1 });
      return done({
        title: `${e.name} Radio`,
        subtitle: e.kind === 'artist' ? `Only ${e.name}` : 'Songs that sound alike',
        icon: 'radio',
        artwork: tracks.find((t) => t.artwork)?.artwork,
        undo,
      });
    }
    case 'pause':
      if (!player.queue.length) return needsQueue();
      await pause();
      return done({ title: 'Paused', subtitle: now?.title, icon: 'pause', artwork: now?.artwork });
    case 'resume':
      if (!player.queue.length) return needsQueue();
      await resume();
      return done({
        title: now?.title ?? 'Playing',
        subtitle: now?.artist,
        icon: 'play',
        artwork: now?.artwork,
      });
    case 'next': {
      if (!player.queue.length) return needsQueue();
      const up = player.queue[player.index + 1];
      await next();
      if (!up) return done({ title: 'End of the queue', icon: 'play-skip-forward' });
      return done({
        title: up.title,
        subtitle: up.artist,
        icon: 'play-skip-forward',
        artwork: up.artwork,
      });
    }
    case 'previous': {
      if (!player.queue.length) return needsQueue();
      const back = player.position <= 3 ? player.queue[player.index - 1] : now;
      await previous();
      return done({
        title: back?.title ?? 'Previous',
        subtitle: back?.artist,
        icon: 'play-skip-back',
        artwork: back?.artwork,
      });
    }
    case 'restart':
      if (!now) return needsQueue();
      await seek(0);
      await resume();
      return done({
        title: now.title,
        subtitle: 'From the start',
        icon: 'refresh',
        artwork: now.artwork,
      });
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
        title:
          cmd.mode === 'off'
            ? 'Repeat off'
            : cmd.mode === 'one'
              ? 'Repeating this song'
              : 'Repeating the queue',
        icon: cmd.mode === 'one' ? 'repeat' : 'repeat',
      });
    case 'love': {
      if (!now) return needsQueue();
      await setFavorite(await openDb(), [now.id], cmd.on);
      bumpLibrary();
      void refreshQueue();
      return done({
        title: cmd.on ? 'Loved' : 'Removed from Loved',
        subtitle: now.title,
        icon: cmd.on ? 'heart' : 'heart-dislike',
        artwork: now.artwork,
      });
    }
    case 'sleep': {
      if (cmd.off) {
        cancelSleep();
        return done({ title: 'Sleep timer off', icon: 'moon-outline' });
      }
      if (!now) return needsQueue();
      const mode: SleepMode = cmd.songs
        ? { kind: 'songs', songs: cmd.songs }
        : { kind: 'minutes', minutes: cmd.minutes ?? 30 };
      startSleep(mode);
      return done({
        title:
          mode.kind === 'songs'
            ? mode.songs === 1
              ? 'Music stops after this song'
              : `Music stops after ${mode.songs} songs`
            : `Sleep timer · ${mode.minutes} min`,
        subtitle: 'The music fades out, then stops',
        icon: 'moon',
        undo: cancelSleep,
      });
    }
    case 'rate': {
      if (!now) return needsQueue();
      const db = await openDb();
      const before = now.rating ?? 0;
      await setRating(db, [now.id], cmd.stars);
      bumpLibrary();
      void refreshQueue();
      return done({
        title: cmd.stars ? `Rated ${'★'.repeat(cmd.stars)}` : 'Rating cleared',
        subtitle: now.title,
        icon: cmd.stars ? 'star' : 'star-outline',
        artwork: now.artwork,
        undo: () =>
          void setRating(db, [now.id], before).then(() => {
            bumpLibrary();
            void refreshQueue();
          }),
      });
    }
    case 'nowPlaying':
      if (!now) return needsQueue();
      return done({
        title: now.title,
        subtitle: [now.artist, now.album].filter(Boolean).join(' · '),
        icon: 'musical-note',
        artwork: now.artwork,
      });
    case 'help':
      return done({
        title: 'Try saying',
        subtitle:
          '“Play Kesariya” · “Arijit ke gaane chalao” · “Something chill” · “Add this to Road Trip” · “Make an evolution of Arijit” · “Show lyrics” · “Open stats” · “Crossfade 6 seconds”',
        icon: 'mic',
      });
    default:
      return manage(cmd, after);
  }
}
