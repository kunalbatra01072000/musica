import { router } from 'expo-router';

import { openDb } from '../db/client';
import {
  addGenreToTracks,
  albumTracks,
  type ArtistRow,
  artistTracks,
  deleteTracks,
  getAlbum,
  getTrack,
  getTracksByIds,
  setFavorite,
  setLongForm,
  setPinned,
  type TrackRow,
} from '../db/repos/library';
import { trackArtists } from '../db/repos/artists';
import { getRemixByTrack } from '../db/repos/remix';
import { addToPlaylist, createPlaylist, listPlaylists, removeEntries } from '../db/repos/playlists';
import { attachLyrics, pickAudioFiles, pickFolder, pickLyricsFiles } from '../import/sources';
import type { ImportDestination } from '../import/destination';
import { openMoveToAlbum, releaseSongsAsSingles } from './albumMove';
import { gcArtwork } from '../lib/maintenance';
import { deleteQuietly } from '../lib/paths';
import { generateLyricsFlow } from '../lyrics/generateFlow';
import { addToQueue, isRecording, playNext, refreshQueue } from '../player/engine';
import { startRadio } from '../radio/start';
import { currentTrack, usePlayer } from '../player/store';
import { remixAvailable } from '../remix/job';
import { chapterIndex, isRemixTrack } from '../remix/useRemix';
import { useStudio } from '../studio/model';
import { prepareAllFlow, sing } from '../studio/sing';
import { guitarAvailable } from '../guitar/model';
import { openPracticeSheet, playGuitar } from '../guitar/open';
import { bumpLibrary } from '../store/library';
import { toast } from '../store/toast';
import { releaseLabel } from './items';
import { plural } from './primitives';
import { openRatingSheet } from './rating';
import { confirm, showActions, showPrompt, type SheetAction } from './sheets';

export async function toggleFavorite(ids: number[], favorite: boolean) {
  const db = await openDb();
  await setFavorite(db, ids, favorite);
  bumpLibrary();
  void refreshQueue();
  toast(
    favorite ? (ids.length > 1 ? `Loved ${ids.length} songs` : 'Loved') : 'Removed from Loved',
    favorite ? 'heart' : 'heart-dislike',
  );
}

export async function queueNext(tracks: TrackRow[]) {
  playNext(tracks);
  toast(
    tracks.length > 1 ? `${tracks.length} songs play next` : 'Playing next',
    'return-down-forward',
  );
}

export async function queueLast(tracks: TrackRow[]) {
  addToQueue(tracks);
  toast(tracks.length > 1 ? `Added ${tracks.length} to queue` : 'Added to queue', 'list');
}

/** Adds songs to a manual playlist, with a toast. */
export async function addSongsToPlaylist(playlistId: number, name: string, trackIds: number[]) {
  await addToPlaylist(await openDb(), playlistId, trackIds);
  bumpLibrary();
  toast(`Added ${plural(trackIds.length, 'song')} to ${name}`, 'checkmark-circle');
}

/** Asks for a name, then makes a playlist of these songs. */
export function newPlaylistWith(trackIds: number[]) {
  showPrompt({
    title: 'New playlist',
    placeholder: 'Name',
    confirm: 'Create',
    onSubmit: async (name) => {
      const id = await createPlaylist(await openDb(), name, 'manual');
      await addSongsToPlaylist(id, name, trackIds);
    },
  });
}

export async function addTracksToPlaylist(trackIds: number[]) {
  const db = await openDb();
  const lists = (await listPlaylists(db)).filter((p) => p.type === 'manual');
  showActions({
    title: 'Add to playlist',
    subtitle: plural(trackIds.length, 'song'),
    actions: [
      {
        label: 'New playlist',
        icon: 'add',
        onPress: () => newPlaylistWith(trackIds),
      },
      ...lists.map<SheetAction>((p) => ({
        label: p.name,
        icon: 'musical-notes-outline',
        onPress: () => void addSongsToPlaylist(p.id, p.name, trackIds),
      })),
    ],
  });
}

export function deleteTracksFlow(ids: number[], onDone?: () => void) {
  confirm({
    title: ids.length > 1 ? `Delete ${ids.length} songs?` : 'Delete song?',
    message: 'Removes the file from musica. This can’t be undone.',
    confirm: 'Delete',
    destructive: true,
    onConfirm: async () => {
      const db = await openDb();
      const paths = await deleteTracks(db, ids);
      paths.forEach(deleteQuietly);
      await gcArtwork(db);
      bumpLibrary();
      await refreshQueue();
      toast(ids.length > 1 ? `Deleted ${ids.length} songs` : 'Deleted', 'trash');
      onDone?.();
    },
  });
}

/** Opens the song's artist, or asks which one when it credits several. */
export async function goToArtist(t: Pick<TrackRow, 'id' | 'artistId'>, before?: () => void) {
  const artists = await trackArtists(await openDb(), t.id);
  const open = (id: number) => {
    before?.();
    router.push(`/artist/${id}`);
  };
  if (artists.length > 1)
    showActions({
      title: 'Go to artist',
      actions: artists.map((a) => ({
        label: a.name,
        icon: 'person-outline' as const,
        onPress: () => open(a.id),
      })),
    });
  else if (artists[0]) open(artists[0].id);
  else if (t.artistId) open(t.artistId);
}

interface TrackActionsContext {
  playlistId?: number;
  entryId?: number;
  /** Runs before an action opens another screen (the full player collapses, so you see it). */
  beforeNavigate?: () => void;
}

/**
 * Where "Go to album" and "Go to artist" lead. For a remix: the song playing in it now (its
 * first song when it isn't playing), and an album remix's album; a custom mix's album stays
 * "musica Remixes". A single says so.
 */
async function goToTargets(t: TrackRow): Promise<{
  album: { id: number; label: string; ownSingle?: boolean } | null;
  artistOf: Pick<TrackRow, 'id' | 'artistId'> | null;
}> {
  const db = await openDb();
  const albumLabel = async (id: number | null) => {
    const a = id ? await getAlbum(db, id) : null;
    if (!a) return null;
    const kind = releaseLabel(a.releaseType) ?? 'album';
    return {
      id: a.id,
      label: `Go to ${kind.toLowerCase() === 'ep' ? 'EP' : kind.toLowerCase()}`,
      ownSingle: a.releaseType === 'single' && a.trackCount === 1,
    };
  };
  const remix = isRemixTrack(t) ? await getRemixByTrack(db, t.id) : null;
  if (!remix) return { album: await albumLabel(t.albumId), artistOf: t.artistId ? t : null };
  const s = usePlayer.getState();
  const chapters = remix.plan.chapters;
  const i =
    currentTrack(s)?.id === t.id && chapters.length ? chapterIndex(chapters, s.position) : 0;
  const songId = chapters[i]?.trackId ?? remix.sources[0];
  const song = songId !== undefined ? await getTrack(db, songId) : null;
  const albumId =
    remix.kind === 'album'
      ? remix.albumId
      : remix.kind === 'evolution'
        ? (song?.albumId ?? null)
        : t.albumId;
  const album = await albumLabel(albumId);
  return {
    album:
      album && song && albumId === song.albumId
        ? { ...album, label: `${album.label}: ${song.album}` }
        : album,
    artistOf: song ?? (t.artistId ? t : null),
  };
}

export function openTrackActions(t: TrackRow, ctx: TrackActionsContext = {}) {
  if (isRecording(t)) return showTrackActions(t, ctx, { album: null, artistOf: null });
  void goToTargets(t)
    .catch(() => ({
      album: t.albumId ? { id: t.albumId, label: 'Go to album' } : null,
      artistOf: t,
    }))
    .then((targets) => showTrackActions(t, ctx, targets));
}

function showTrackActions(
  t: TrackRow,
  ctx: TrackActionsContext,
  targets: Awaited<ReturnType<typeof goToTargets>>,
) {
  const go = (to: Parameters<typeof router.push>[0]) => {
    ctx.beforeNavigate?.();
    router.push(to);
  };
  // A studio recording playing in the player: its own actions.
  if (isRecording(t)) {
    showActions({
      title: t.title,
      subtitle: t.artist ?? undefined,
      actions: [
        { label: 'Open recording', icon: 'mic-outline', onPress: () => go(`/recording/${-t.id}`) },
      ],
    });
    return;
  }
  const actions: SheetAction[] = [
    ...(isRemixTrack(t)
      ? [
          {
            label: 'Tracklist & remix again',
            icon: 'color-wand-outline' as const,
            onPress: () => go(`/remix/${t.id}`),
          },
        ]
      : []),
    ...(useStudio.getState().enabled && !isRemixTrack(t)
      ? [
          {
            label: 'Sing',
            icon: 'mic-outline' as const,
            onPress: () => void sing(t, ctx.beforeNavigate),
          },
          ...(guitarAvailable()
            ? [
                {
                  label: 'Play guitar',
                  icon: 'musical-notes-outline' as const,
                  onPress: () => void playGuitar(t, ctx.beforeNavigate),
                },
                {
                  label: 'Guitar practice sheet',
                  icon: 'document-text-outline' as const,
                  onPress: () => openPracticeSheet(t, ctx.beforeNavigate),
                },
              ]
            : []),
        ]
      : []),
    { label: 'Play next', icon: 'return-down-forward', onPress: () => void queueNext([t]) },
    { label: 'Add to queue', icon: 'list', onPress: () => void queueLast([t]) },
    {
      label: 'Start radio',
      icon: 'radio-outline',
      onPress: () => void startRadio({ title: t.title, seedTracks: [t] }),
    },
    ...(remixAvailable() && !isRemixTrack(t) && !t.longForm && t.duration >= 45
      ? [
          {
            label: 'Remix this song',
            icon: 'color-wand-outline' as const,
            onPress: () => go({ pathname: '/remix/new', params: { edit: String(t.id) } }),
          },
          ...(useStudio.getState().enabled
            ? [
                {
                  label: 'Mash up with…',
                  icon: 'layers-outline' as const,
                  onPress: () => go({ pathname: '/remix/new', params: { versus: String(t.id) } }),
                },
              ]
            : []),
        ]
      : []),
    {
      label: 'Add to playlist',
      icon: 'add-circle-outline',
      onPress: () => void addTracksToPlaylist([t.id]),
    },
    {
      label: t.favorite ? 'Unlove' : 'Love',
      icon: t.favorite ? 'heart-dislike-outline' : 'heart-outline',
      onPress: () => void toggleFavorite([t.id], !t.favorite),
    },
    {
      label: t.rating ? `Rating · ${'★'.repeat(t.rating)}` : 'Rate…',
      icon: t.rating ? 'star' : 'star-outline',
      onPress: () => openRatingSheet([t.id], t.rating ?? 0, t.title),
    },
  ];
  const { album, artistOf } = targets;
  if (album)
    actions.push({
      label: album.label,
      icon: 'disc-outline',
      onPress: () => go(`/album/${album.id}`),
    });
  if (artistOf)
    actions.push({
      label: 'Go to artist',
      icon: 'person-outline',
      onPress: () => void goToArtist(artistOf, ctx.beforeNavigate),
    });
  actions.push(
    {
      label: 'Move to album…',
      icon: 'albums-outline',
      onPress: () => void openMoveToAlbum([t.id]),
    },
    ...(isRemixTrack(t) || album?.ownSingle
      ? []
      : [
          {
            label: 'Release as a single',
            icon: 'musical-note-outline' as const,
            onPress: () => void releaseSongsAsSingles([t.id]),
          },
        ]),
    {
      label: 'Edit info',
      icon: 'create-outline',
      onPress: () => go({ pathname: '/edit/track', params: { ids: String(t.id) } }),
    },
    {
      label: t.longForm ? 'Play as music' : 'Play as audiobook',
      icon: t.longForm ? 'musical-note-outline' : 'book-outline',
      onPress: async () => {
        await setLongForm(await openDb(), [t.id], t.longForm ? 0 : 1);
        bumpLibrary();
        await refreshQueue();
        toast(
          t.longForm ? 'Plays as music' : 'Plays as audiobook · remembers your place',
          t.longForm ? 'musical-note' : 'book',
        );
      },
    },
    {
      label: 'Lyrics…',
      icon: 'chatbubble-ellipses-outline',
      onPress: () =>
        showActions({
          title: 'Lyrics',
          subtitle: t.title,
          actions: [
            { label: 'Edit & sync', icon: 'create-outline', onPress: () => go(`/lyrics/${t.id}`) },
            {
              label: 'Get lyrics',
              icon: 'sparkles-outline',
              onPress: () => void generateLyricsFlow(t),
            },
            {
              label: 'Add .lrc file',
              icon: 'document-text-outline',
              onPress: () => void attachLyrics(t.id),
            },
          ],
        }),
    },
  );
  if (ctx.playlistId && ctx.entryId) {
    const { playlistId, entryId } = ctx;
    actions.push({
      label: 'Remove from playlist',
      icon: 'remove-circle-outline',
      destructive: true,
      onPress: async () => {
        await removeEntries(await openDb(), playlistId, [entryId]);
        bumpLibrary();
      },
    });
  }
  actions.push({
    label: 'Delete from library',
    icon: 'trash-outline',
    destructive: true,
    onPress: () => deleteTracksFlow([t.id]),
  });
  showActions({
    title: t.title,
    subtitle: [t.artist, t.album].filter(Boolean).join(' · '),
    artwork: t.artwork,
    seed: t.album ?? t.title,
    actions,
  });
}

export async function tracksFor(ids: number[]) {
  return getTracksByIds(await openDb(), ids);
}

export function openImportSheet(dest?: ImportDestination, extra: SheetAction[] = []) {
  if (dest) {
    showActions({
      title: `Add to ${dest.name}`,
      actions: [
        ...extra,
        {
          label: 'Import files',
          icon: 'document-outline',
          onPress: () => void pickAudioFiles(dest),
        },
        {
          label: 'Import folder',
          icon: 'folder-open-outline',
          onPress: () => void pickFolder(dest),
        },
      ],
    });
    return;
  }
  showActions({
    title: 'Import',
    actions: [
      { label: 'Files', icon: 'document-outline', onPress: () => void pickAudioFiles() },
      { label: 'Folder', icon: 'folder-open-outline', onPress: () => void pickFolder() },
      {
        label: 'From a computer (Wi‑Fi)',
        icon: 'laptop-outline',
        onPress: () => router.push('/transfer'),
      },
      { label: 'Into a new album…', icon: 'disc-outline', onPress: newAlbumFlow },
      { label: 'Into a new artist…', icon: 'person-add-outline', onPress: newArtistFlow },
      {
        label: 'Lyrics (.lrc)',
        icon: 'document-text-outline',
        onPress: () => void pickLyricsFiles(),
      },
    ],
  });
}

/** Names a new album, then imports music into it (it's created when the first song lands). */
export function newAlbumFlow() {
  showPrompt({
    title: 'New album',
    placeholder: 'Album name',
    confirm: 'Next',
    onSubmit: (name) => openImportSheet({ kind: 'newAlbum', name }),
  });
}

/** Names a new artist, then imports music by them. */
export function newArtistFlow() {
  showPrompt({
    title: 'New artist',
    placeholder: 'Artist name',
    confirm: 'Next',
    onSubmit: (name) => openImportSheet({ kind: 'newArtist', name }),
  });
}

/** Pins an album or artist to the top of the Library, or unpins it. */
export async function togglePin(kind: 'album' | 'artist', id: number, pinned: boolean) {
  await setPinned(await openDb(), kind, id, pinned);
  bumpLibrary();
  toast(pinned ? 'Pinned to the top of Library' : 'Unpinned', pinned ? 'pin' : 'pin-outline');
}

const pinAction = (kind: 'album' | 'artist', id: number, pinnedAt: number | null): SheetAction => ({
  label: pinnedAt ? 'Unpin' : 'Pin to top of Library',
  icon: pinnedAt ? 'pin' : 'pin-outline',
  onPress: () => void togglePin(kind, id, !pinnedAt),
});

/** Long-press on an artist in the Library. */
export function openArtistActions(artist: Pick<ArtistRow, 'id' | 'name' | 'artwork' | 'pinnedAt'>) {
  showActions({
    title: artist.name,
    artwork: artist.artwork,
    seed: artist.name,
    actions: [
      pinAction('artist', artist.id, artist.pinnedAt),
      {
        label: 'Artist radio',
        icon: 'radio-outline',
        onPress: async () => {
          const tracks = await artistTracks(await openDb(), artist.id);
          void startRadio({
            title: artist.name,
            seedTracks: tracks.slice(0, 12),
            artistId: artist.id,
            lead: 1,
          });
        },
      },
      {
        label: 'Open artist',
        icon: 'person-outline',
        onPress: () => router.push(`/artist/${artist.id}`),
      },
    ],
  });
}

export async function openAlbumActions(album: {
  id: number;
  title: string;
  albumArtist: string | null;
  artwork: string | null;
}) {
  const db = await openDb();
  const [tracks, row] = await Promise.all([albumTracks(db, album.id), getAlbum(db, album.id)]);
  showActions({
    title: album.title,
    subtitle: album.albumArtist ?? undefined,
    artwork: album.artwork,
    seed: album.title,
    actions: [
      pinAction('album', album.id, row?.pinnedAt ?? null),
      { label: 'Play next', icon: 'return-down-forward', onPress: () => void queueNext(tracks) },
      { label: 'Add to queue', icon: 'list', onPress: () => void queueLast(tracks) },
      {
        label: 'Album radio',
        icon: 'radio-outline',
        onPress: () => void startRadio({ title: album.title, seedTracks: tracks, lead: 1 }),
      },
      {
        label: 'Add to playlist',
        icon: 'add-circle-outline',
        onPress: () => void addTracksToPlaylist(tracks.map((t) => t.id)),
      },
      ...(useStudio.getState().enabled && tracks.length
        ? [
            {
              label: 'Prepare all for karaoke',
              icon: 'mic-outline' as const,
              onPress: () => void prepareAllFlow(tracks),
            },
          ]
        : []),
      ...(tracks.length >= 2
        ? [
            {
              label: 'Album remix',
              icon: 'color-wand-outline' as const,
              onPress: () =>
                router.push({ pathname: '/remix/new', params: { album: String(album.id) } }),
            },
          ]
        : []),
      {
        label: 'Edit album',
        icon: 'create-outline',
        onPress: () => router.push(`/edit/album/${album.id}`),
      },
      {
        label: 'Delete album',
        icon: 'trash-outline',
        destructive: true,
        onPress: () => deleteTracksFlow(tracks.map((t) => t.id)),
      },
    ],
  });
}

export function bulkAddGenre(ids: number[], onDone?: () => void) {
  showPrompt({
    title: 'Add genre',
    placeholder: 'e.g. Lo-fi',
    confirm: 'Add',
    onSubmit: async (name) => {
      await addGenreToTracks(await openDb(), ids, name);
      bumpLibrary();
      toast(`${name} added to ${plural(ids.length, 'song')}`, 'pricetag');
      onDone?.();
    },
  });
}
