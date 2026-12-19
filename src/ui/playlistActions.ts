import { router } from 'expo-router';

import { openDb } from '../db/client';
import { createPlaylist, deletePlaylist, type PlaylistRow } from '../db/repos/playlists';
import { bumpLibrary } from '../store/library';
import { confirm, showActions, showPrompt } from './sheets';

export function newPlaylistFlow() {
  showActions({
    title: 'New',
    actions: [
      {
        label: 'Playlist',
        icon: 'musical-notes-outline',
        onPress: () =>
          showPrompt({
            title: 'New playlist',
            placeholder: 'Name',
            confirm: 'Create',
            onSubmit: async (name) => {
              const id = await createPlaylist(await openDb(), name, 'manual');
              bumpLibrary();
              router.push(`/playlist/${id}`);
              router.push(`/pick/${id}`);
            },
          }),
      },
      {
        label: 'Smart playlist',
        icon: 'sparkles-outline',
        onPress: () => router.push('/smart/new'),
      },
    ],
  });
}

export function confirmDeletePlaylist(p: Pick<PlaylistRow, 'id' | 'name'>, onDone?: () => void) {
  confirm({
    title: `Delete “${p.name}”?`,
    message: 'Songs stay in your library.',
    confirm: 'Delete',
    destructive: true,
    onConfirm: async () => {
      await deletePlaylist(await openDb(), p.id);
      bumpLibrary();
      onDone?.();
    },
  });
}

export function renamePlaylistFlow(
  p: Pick<PlaylistRow, 'id' | 'name'>,
  rename: (name: string) => Promise<void>,
) {
  showPrompt({
    title: 'Rename',
    initial: p.name,
    confirm: 'Save',
    onSubmit: (n) => void rename(n),
  });
}
