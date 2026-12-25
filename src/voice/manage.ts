import { router } from 'expo-router';

import { openDb } from '../db/client';
import { albumTracks, foldText, getAlbum, type TrackRow } from '../db/repos/library';
import {
  addToPlaylist,
  createPlaylist,
  deletePlaylist,
  listPlaylists,
  removeEntries,
} from '../db/repos/playlists';
import {
  artistSongsByYear,
  latestAlbumRemix,
  latestEvolution,
  remixTrackIds,
} from '../db/repos/remix';
import { startAutoLyrics } from '../lyrics/auto';
import { generateLyricsFlow } from '../lyrics/generateFlow';
import { setOnline } from '../online/settings';
import { deleteTracks } from '../db/repos/library';
import { gcArtwork } from '../lib/maintenance';
import { deleteQuietly } from '../lib/paths';
import { CROSSFADE_OPTIONS, fmtRate, SPEEDS } from '../player/crossfade';
import {
  clearQueue,
  playTracks,
  refreshQueue,
  removeFromQueue,
  setCrossfade,
  setRate,
  setSmartShuffle,
} from '../player/engine';
import { shufflePlay } from '../radio/start';
import { currentTrack, openPlayer, usePlayer } from '../player/store';
import { remixAvailable, type RemixRequest, useRemixJob } from '../remix/job';
import { REMIX_LENGTHS } from '../remix/length';
import { albumRemixSongs, MAX_SONGS, pickEras } from '../remix/select';
import { setRemixLength } from '../remix/settings';
import { startRemix } from '../remix/start';
import { enableStudio } from '../studio/enable';
import { setStudioMode, STUDIO_MODEL, useStudio } from '../studio/model';
import { sing } from '../studio/sing';
import { bumpLibrary } from '../store/library';
import {
  done,
  fail,
  type Outcome,
  pickEntity,
  plural,
  resolveTarget,
  snapshotUndo,
  type Target,
} from './find';
import type { Screen, SettingChange, Subject, VoiceCommand } from './grammar';
import { setSpoken } from './prefs';
import { rank, voiceIndex } from './resolve';
import type { VoiceResult } from './store';

/**
 * Voice commands beyond playback: playlists, remixes, lyrics, karaoke, screens and settings.
 * Long-running (remixes), privacy (internet lookups) and Studio changes ask first; downloads
 * still go through their own consent sheets.
 */

type After = (o: Outcome) => void;
type Cmd<I extends VoiceCommand['intent']> = Extract<VoiceCommand, { intent: I }>;

/** Speech comes in lowercase: "road trip" → "Road Trip". */
export const titleCase = (s: string) =>
  s.trim().replace(/(^|\s)(\p{L})/gu, (_, sp: string, c: string) => sp + c.toUpperCase());

const confirm = (
  title: string,
  message: string,
  label: string,
  icon: VoiceResult['icon'],
  run: () => Promise<Outcome>,
  destructive = false,
): Outcome => ({ kind: 'confirm', title, message, confirm: label, icon, run, destructive });

// ---------- Playlists ----------

async function createList(cmd: Cmd<'createPlaylist'>, after: After): Promise<Outcome> {
  const name = titleCase(cmd.name);
  if (!name) return fail('Say its name too: “create a playlist called Road Trip”');
  const db = await openDb();
  const same = (await listPlaylists(db)).find((p) => foldText(p.name) === foldText(name));
  if (same) return fail(`You already have a playlist called “${same.name}”`);
  const make = async (tracks: TrackRow[], artwork: string | null = null): Promise<Outcome> => {
    const id = await createPlaylist(db, name, 'manual');
    if (tracks.length)
      await addToPlaylist(
        db,
        id,
        tracks.map((t) => t.id),
      );
    bumpLibrary();
    return done({
      title: name,
      subtitle: tracks.length ? `New playlist · ${plural(tracks.length, 'song')}` : 'New playlist',
      icon: 'list',
      artwork,
      action: { label: 'Open', run: () => router.push(`/playlist/${id}`) },
      undo: () => void deletePlaylist(db, id).then(bumpLibrary),
    });
  };
  if (!cmd.add) return make([]);
  return resolveTarget(cmd.add, (t) => make(t.tracks, t.artwork), after);
}

async function addToList(cmd: Cmd<'addToPlaylist'>, after: After): Promise<Outcome> {
  const db = await openDb();
  const index = await voiceIndex(db);
  if (!rank(index, cmd.playlist, ['playlist']).length) {
    const name = titleCase(cmd.playlist);
    return confirm(
      `Create “${name}”?`,
      `There’s no playlist called “${name}” yet. musica can make it and add this to it.`,
      'Create',
      'add-circle',
      () => createList({ intent: 'createPlaylist', name, add: cmd.what }, after),
    );
  }
  return pickEntity(
    { query: cmd.playlist, kinds: ['playlist'] },
    async (pl) => {
      if (pl.smart) return fail(`“${pl.name}” is a smart playlist: it picks its own songs`);
      return resolveTarget(
        cmd.what,
        async (t) => {
          const ids = t.tracks.map((x) => x.id);
          await addToPlaylist(db, pl.id, ids);
          bumpLibrary();
          const added = await db.all<{ id: number }>(
            'SELECT id FROM playlist_tracks WHERE playlist_id = ? ORDER BY id DESC LIMIT ?',
            [pl.id, ids.length],
          );
          return done({
            title: pl.name,
            subtitle:
              ids.length === 1
                ? `Added “${t.tracks[0]!.title}”`
                : `Added ${plural(ids.length, 'song')}`,
            icon: 'add-circle',
            artwork: t.artwork,
            undo: () =>
              void removeEntries(
                db,
                pl.id,
                added.map((a) => a.id),
              ).then(bumpLibrary),
          });
        },
        after,
      );
    },
    after,
    { anyKind: false },
  );
}

// ---------- Remixes ----------

const remixable = (tracks: TrackRow[], remixes: Set<number>) =>
  tracks.filter((t) => !remixes.has(t.id) && !t.longForm && t.duration >= 45);

function startIt(
  req: RemixRequest,
  title: string,
  message: string,
  artwork: string | null,
): Outcome {
  return confirm(
    title,
    `${message} It’s made in the background; musica says when it’s ready.`,
    'Make it',
    'color-wand',
    async () => {
      if (useRemixJob.getState().running)
        return fail('musica is already making a remix. Try again when it’s ready');
      void startRemix(req);
      return done({
        title: 'Making your remix',
        subtitle: 'musica lets you know when it’s ready',
        icon: 'color-wand',
        artwork,
      });
    },
  );
}

async function evolutionOf(t: Target): Promise<Outcome> {
  const e = t.entity;
  if (!e || e.kind !== 'artist') return fail('Say an artist: “make an evolution of Arijit Singh”');
  const db = await openDb();
  const eras = pickEras(await artistSongsByYear(db, e.id));
  if (eras.length < 2)
    return fail(
      `${e.name}’s songs need years from at least two eras. Open ${e.name} and tap Evolution remix`,
    );
  const old = await latestEvolution(db, e.id);
  return startIt(
    { kind: 'evolution', artistId: e.id, artistName: e.name },
    `Make an evolution of ${e.name}?`,
    `${plural(eras.length, 'era')}, oldest first.${old ? ' It replaces the current evolution.' : ''}`,
    t.artwork,
  );
}

async function albumRemixOf(t: Target): Promise<Outcome> {
  const e = t.entity;
  if (!e || e.kind !== 'album') return fail('Say an album: “remix the album Divide”');
  const db = await openDb();
  const songs = albumRemixSongs(await albumTracks(db, e.id), await remixTrackIds(db));
  if (songs.length < 2) return fail(`“${e.name}” needs at least two songs for a remix`);
  const [album, old] = await Promise.all([getAlbum(db, e.id), latestAlbumRemix(db, e.id)]);
  return startIt(
    { kind: 'album', albumId: e.id, artistId: album?.albumArtistId ?? undefined },
    `Remix the album ${e.name}?`,
    `${plural(songs.length, 'song')} in one continuous mix.${old ? ' It replaces the album’s current remix.' : ''}`,
    t.artwork,
  );
}

async function mixOf(t: Target): Promise<Outcome> {
  const remixes = await remixTrackIds(await openDb());
  let songs = remixable(t.tracks, remixes);
  // Many songs (an artist, a mix): the most played make the cut.
  if (songs.length > MAX_SONGS) songs = [...songs].sort((a, b) => b.playCount - a.playCount);
  songs = songs.slice(0, MAX_SONGS);
  if (songs.length < 2)
    return fail(`A remix needs at least two songs (“${t.name}” has ${songs.length})`);
  return startIt(
    { kind: 'mix', trackIds: songs.map((s) => s.id) },
    `Make a remix of ${t.name}?`,
    `${plural(songs.length, 'song')} blended like a DJ set.`,
    t.artwork,
  );
}

async function remix(cmd: Cmd<'makeRemix'>, after: After): Promise<Outcome> {
  if (!remixAvailable()) return fail('Remixes need the latest musica build');
  if (useRemixJob.getState().running)
    return fail('musica is already making a remix. Try again when it’s ready');
  if (cmd.kind === 'evolution')
    return resolveTarget(cmd.what, evolutionOf, after, { anyKind: false });
  if (cmd.kind === 'album') return resolveTarget(cmd.what, albumRemixOf, after, { anyKind: false });
  // "Remix Divide": an album makes an album remix.
  return resolveTarget(
    cmd.what,
    (t) => (t.entity?.kind === 'album' ? albumRemixOf(t) : mixOf(t)),
    after,
  );
}

// ---------- Lyrics and karaoke ----------

function lyrics(get: boolean): Outcome {
  const now = currentTrack(usePlayer.getState());
  if (!now) return fail('Nothing is playing');
  if (!get) {
    openPlayer('lyrics');
    return done({
      title: now.title,
      subtitle: 'Lyrics',
      icon: 'document-text',
      artwork: now.artwork,
    });
  }
  // Online first when lookups are on, else the speech model (offered for download if missing).
  void generateLyricsFlow(now);
  return done({
    title: 'Getting lyrics',
    subtitle: now.title,
    icon: 'document-text',
    artwork: now.artwork,
  });
}

function studioOn(): Outcome {
  return confirm(
    'Turn on Studio mode?',
    `Karaoke: musica removes the singer on this phone. The first time it needs a ${STUDIO_MODEL.mb} MB download.`,
    'Turn on',
    'mic',
    async () => {
      enableStudio();
      return done({
        title: 'Studio mode',
        subtitle: 'Tap Sing on any song, or say “sing …”',
        icon: 'mic',
      });
    },
  );
}

async function karaoke(what: Subject, after: After): Promise<Outcome> {
  if (!useStudio.getState().enabled) return studioOn();
  return resolveTarget(
    what,
    async (t) => {
      const song = t.tracks[0];
      if (!song || (t.tracks.length > 1 && t.entity?.kind !== 'song'))
        return fail('Say a song to sing: “sing Kesariya”');
      if (t.entity?.kind === 'remix') return fail('Remixes can’t be sung. Pick a song');
      await sing(song);
      return done({ title: song.title, subtitle: 'Karaoke', icon: 'mic', artwork: song.artwork });
    },
    after,
    { accept: (e) => e.kind === 'song' },
  );
}

// ---------- Screens ----------

const SCREEN_NAMES: Record<Screen, string> = {
  home: 'Home',
  library: 'Library',
  songs: 'Songs',
  albums: 'Albums',
  artists: 'Artists',
  genres: 'Genres',
  search: 'Search',
  playlists: 'Playlists',
  settings: 'Settings',
  stats: 'Listening stats',
  wrapped: 'Wrapped',
  karaoke: 'Karaoke',
  recordings: 'My recordings',
  studio: 'Studio',
  health: 'Library health',
  suggestions: 'Suggestions',
  transfer: 'Wi‑Fi transfer',
  newRemix: 'New remix',
};

function openScreen(screen: Screen): Outcome {
  switch (screen) {
    case 'home':
      router.navigate('/');
      break;
    case 'library':
    case 'search':
    case 'playlists':
    case 'settings':
      router.navigate(`/${screen}`);
      break;
    case 'songs':
    case 'albums':
    case 'artists':
    case 'genres':
      router.navigate({ pathname: '/library', params: { tab: screen } });
      break;
    case 'wrapped':
      router.push(`/wrapped/${new Date().getFullYear()}`);
      break;
    case 'health':
      router.push('/health');
      break;
    case 'newRemix':
      router.push('/remix/new');
      break;
    default:
      router.push(`/${screen}`);
  }
  return done({ title: SCREEN_NAMES[screen], subtitle: 'Opened', icon: 'open-outline' });
}

async function openItem(what: Subject, after: After): Promise<Outcome> {
  if ('this' in what && what.this === 'queue') return fail('Say what to open');
  return resolveTarget(
    what,
    async (t) => {
      const e = t.entity;
      if (t.collection) router.push(`/collection/${encodeURIComponent(t.collection)}`);
      else if (!e) return fail('Say what to open');
      else if (e.kind === 'album') router.push(`/album/${e.id}`);
      else if (e.kind === 'artist') router.push(`/artist/${e.id}`);
      else if (e.kind === 'playlist') router.push(`/playlist/${e.id}`);
      else if (e.kind === 'genre') router.push(`/genre/${e.id}`);
      else if (e.kind === 'remix') router.push(`/remix/${e.id}`);
      else {
        const albumId = t.tracks[0]?.albumId;
        if (!albumId) return fail(`“${e.name}” isn’t on an album`);
        router.push(`/album/${albumId}`);
      }
      return done({ title: t.name, subtitle: 'Opened', icon: 'open-outline', artwork: t.artwork });
    },
    after,
  );
}

// ---------- Settings ----------

const nearest = <T extends number>(options: readonly T[], x: number): T =>
  options.reduce((a, b) => (Math.abs(b - x) < Math.abs(a - x) ? b : a));

function setting(s: SettingChange): Outcome {
  switch (s.key) {
    case 'crossfade': {
      const v = nearest(CROSSFADE_OPTIONS, s.seconds);
      setCrossfade(v);
      return done({ title: v ? `Crossfade ${v} s` : 'Crossfade off', icon: 'git-merge' });
    }
    case 'speed': {
      const r = nearest(SPEEDS, s.rate);
      setRate(r);
      return done({
        title: `Audiobook speed ${fmtRate(r)}`,
        subtitle: 'Music always plays at 1×',
        icon: 'speedometer',
      });
    }
    case 'smartShuffle':
      setSmartShuffle(s.on);
      return done({ title: s.on ? 'Smart shuffle on' : 'Smart shuffle off', icon: 'shuffle' });
    case 'remixLength':
      void setRemixLength(s.kind, s.length);
      return done({
        title: `${s.kind === 'album' ? 'Album' : 'Evolution'} remixes: ${REMIX_LENGTHS[s.length].label}`,
        icon: 'color-wand',
      });
    case 'online':
      return s.on
        ? confirm(
            'Turn on internet lookups?',
            'Finds album covers, release years, genres, moods and lyrics online (iTunes, MusicBrainz, ReccoBeats, LRCLIB). Only song, album and artist names are sent, never your music.',
            'Turn on',
            'globe',
            async () => {
              await setOnline(true);
              startAutoLyrics();
              return done({ title: 'Internet lookups on', icon: 'globe' });
            },
          )
        : confirm(
            'Turn off internet lookups?',
            'musica stops looking things up online. Nothing already found is removed.',
            'Turn off',
            'globe',
            async () => {
              await setOnline(false);
              return done({ title: 'Internet lookups off', icon: 'globe' });
            },
          );
    case 'studio':
      return s.on
        ? studioOn()
        : confirm(
            'Turn off Studio mode?',
            'Songs ready to sing and your recordings stay.',
            'Turn off',
            'mic-off',
            async () => {
              await setStudioMode(false);
              return done({ title: 'Studio mode off', icon: 'mic-off' });
            },
          );
    case 'spoken':
      void setSpoken(s.on);
      return done({
        title: s.on ? 'Spoken replies on' : 'Spoken replies off',
        subtitle: s.on ? 'musica says what it did' : 'Card and a tap only',
        icon: s.on ? 'volume-high' : 'volume-mute',
      });
  }
}

// ---------- Follow-ups and removing things ----------

/** "More by him", "play this album": the playing song's artist or album. */
async function playThis(cmd: Cmd<'playThis'>, after: After): Promise<Outcome> {
  return resolveTarget(
    { this: cmd.what },
    async (t) => {
      const undo = snapshotUndo();
      if (cmd.what === 'artist') await shufflePlay(t.tracks, t.context);
      else await playTracks(t.tracks, 0, { shuffle: !!cmd.shuffle, context: t.context });
      return done({
        title: t.name,
        subtitle: cmd.what === 'artist' ? 'Artist' : 'Album',
        icon: cmd.what === 'artist' ? 'person' : 'disc',
        artwork: t.artwork,
        undo,
      });
    },
    after,
  );
}

async function deleteSongs(tracks: TrackRow[]): Promise<Outcome> {
  const db = await openDb();
  const paths = await deleteTracks(
    db,
    tracks.map((t) => t.id),
  );
  paths.forEach(deleteQuietly);
  await gcArtwork(db);
  bumpLibrary();
  await refreshQueue();
  return done({
    title:
      tracks.length === 1
        ? `Deleted “${tracks[0]!.title}”`
        : `Deleted ${plural(tracks.length, 'song')}`,
    icon: 'trash',
  });
}

/** Deleting a song (its file) or a playlist: always asked on the card first, and can't be undone. */
async function remove(cmd: Cmd<'delete'>, after: After): Promise<Outcome> {
  if ('this' in cmd.what && cmd.what.this === 'queue')
    return fail('Say “clear the queue” to empty it');
  return resolveTarget(
    cmd.what,
    async (t) => {
      const e = t.entity;
      if (e?.kind === 'playlist')
        return confirm(
          `Delete “${e.name}”?`,
          'The playlist goes; its songs stay in your library.',
          'Delete',
          'trash',
          async () => {
            await deletePlaylist(await openDb(), e.id);
            bumpLibrary();
            return done({ title: `Deleted “${e.name}”`, subtitle: 'Playlist', icon: 'trash' });
          },
          true,
        );
      if (e?.kind !== 'song' && e?.kind !== 'remix')
        return fail('Delete albums, artists and mixes from their ⋯ menu');
      const song = t.tracks[0]!;
      return confirm(
        `Delete “${song.title}”?`,
        'Removes the file from musica. This can’t be undone.',
        'Delete',
        'trash',
        () => deleteSongs([song]),
        true,
      );
    },
    after,
  );
}

async function removeFromList(cmd: Cmd<'removeFrom'>, after: After): Promise<Outcome> {
  const db = await openDb();
  return pickEntity(
    { query: cmd.playlist, kinds: ['playlist'] },
    async (pl) => {
      if (pl.smart) return fail(`“${pl.name}” is a smart playlist: change its rules instead`);
      return resolveTarget(
        cmd.what,
        async (t) => {
          const ids = t.tracks.map((x) => x.id);
          const entries = await db.all<{ id: number; trackId: number }>(
            `SELECT id, track_id AS trackId FROM playlist_tracks
             WHERE playlist_id = ? AND track_id IN (${ids.map(() => '?').join(',')})`,
            [pl.id, ...ids],
          );
          if (!entries.length) return fail(`“${t.name}” isn’t in ${pl.name}`);
          await removeEntries(
            db,
            pl.id,
            entries.map((x) => x.id),
          );
          bumpLibrary();
          return done({
            title: pl.name,
            subtitle: `Removed ${entries.length === 1 ? `“${t.tracks[0]!.title}”` : plural(entries.length, 'song')}`,
            icon: 'remove-circle',
            undo: () =>
              void addToPlaylist(
                db,
                pl.id,
                entries.map((x) => x.trackId),
              ).then(bumpLibrary),
          });
        },
        after,
      );
    },
    after,
    { anyKind: false },
  );
}

function dequeue(): Outcome {
  const s = usePlayer.getState();
  const now = currentTrack(s);
  if (!now) return fail('Nothing is playing');
  removeFromQueue(s.index);
  return done({
    title: 'Removed from the queue',
    subtitle: now.title,
    icon: 'remove-circle',
    artwork: now.artwork,
  });
}

function clearAll(): Promise<Outcome> | Outcome {
  const n = usePlayer.getState().queue.length;
  if (!n) return fail('The queue is already empty');
  const run = async (): Promise<Outcome> => {
    const undo = snapshotUndo();
    clearQueue();
    return done({ title: 'Queue cleared', subtitle: plural(n, 'song'), icon: 'trash', undo });
  };
  // A short queue just goes (with Undo); a long one asks first.
  if (n <= 10) return run();
  return confirm(
    `Clear the queue?`,
    `${plural(n, 'song')} come off the queue.`,
    'Clear',
    'trash',
    run,
  );
}

/** Phase 2+ commands (playback lives in actions.ts). */
export async function manage(cmd: VoiceCommand, after: After): Promise<Outcome> {
  switch (cmd.intent) {
    case 'createPlaylist':
      return createList(cmd, after);
    case 'addToPlaylist':
      return addToList(cmd, after);
    case 'makeRemix':
      return remix(cmd, after);
    case 'lyrics':
      return lyrics(cmd.get);
    case 'karaoke':
      return karaoke(cmd.what, after);
    case 'open':
      return openScreen(cmd.screen);
    case 'openItem':
      return openItem(cmd.what, after);
    case 'setting':
      return setting(cmd.setting);
    case 'playThis':
      return playThis(cmd, after);
    case 'delete':
      return remove(cmd, after);
    case 'removeFrom':
      return removeFromList(cmd, after);
    case 'dequeue':
      return dequeue();
    case 'clearQueue':
      return clearAll();
    case 'yes':
    case 'no':
    case 'pick':
      return fail('Nothing to answer. Say what to play');
    default:
      return fail('Didn’t understand that. Say “help” for ideas');
  }
}
