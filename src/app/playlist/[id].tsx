import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { openDb } from '@/db/client';
import {
  getPlaylist,
  manualEntries,
  type PlaylistEntry,
  playlistTracks,
  reorderEntries,
  updatePlaylist,
} from '@/db/repos/playlists';
import { useQuery } from '@/hooks/useQuery';
import { gcArtwork } from '@/lib/maintenance';
import { bumpLibrary } from '@/store/library';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, space } from '@/theme/tokens';
import { openImportSheet, openTrackActions } from '@/ui/actions';
import { pickArtworkImage } from '@/ui/artworkPicker';
import { confirmDeletePlaylist, renamePlaylistFlow } from '@/ui/playlistActions';
import {
  Artwork,
  Button,
  EmptyState,
  fmtDuration,
  IconButton,
  Mosaic,
  plural,
  Txt,
} from '@/ui/primitives';
import { ReorderableList } from '@/ui/Reorderable';
import { CollectionScreen, useBottomPad } from '@/ui/Screen';
import { showActions } from '@/ui/sheets';
import { useStudio } from '@/studio/model';
import { prepareAllFlow } from '@/studio/sing';

export default function PlaylistScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const pid = Number(id);
  const [reordering, setReordering] = useState(false);
  const { data: playlist, loading } = useQuery((db) => getPlaylist(db, pid), [pid]);
  const { data: tracks } = useQuery(
    (db) => getPlaylist(db, pid).then((p) => (p ? playlistTracks(db, p) : [])),
    [pid],
  );

  if (!loading && !playlist)
    return (
      <EmptyState icon="musical-notes-outline" title="Playlist not found" style={{ flex: 1 }} />
    );
  if (reordering && playlist)
    return <Reorder playlistId={pid} onDone={() => setReordering(false)} />;

  const list = tracks ?? [];
  const smart = playlist?.type === 'smart';
  const covers = playlist?.artwork
    ? [playlist.artwork]
    : [...new Set(list.map((t) => t.artwork).filter((a): a is string => !!a))].slice(0, 4);
  const total = list.reduce((n, t) => n + t.duration, 0);
  const canReorder = !smart && list.length > 1;

  const setCover = async (path: string | null) => {
    const db = await openDb();
    await updatePlaylist(db, pid, { artwork: path });
    bumpLibrary();
    void gcArtwork(db);
  };

  const more = () => {
    if (!playlist) return;
    showActions({
      title: playlist.name,
      actions: [
        ...(smart
          ? [
              {
                label: 'Smart remix',
                icon: 'sparkles-outline' as const,
                onPress: () =>
                  router.push({ pathname: '/remix/new', params: { playlist: String(pid) } }),
              },
            ]
          : []),
        smart
          ? {
              label: 'Edit rules',
              icon: 'options-outline',
              onPress: () => router.push(`/smart/${pid}`),
            }
          : {
              label: 'Add songs',
              icon: 'add-circle-outline',
              onPress: () => router.push(`/pick/${pid}`),
            },
        ...(useStudio.getState().enabled && list.length
          ? [
              {
                label: 'Prepare all for karaoke',
                icon: 'mic-outline' as const,
                onPress: () => void prepareAllFlow(list),
              },
            ]
          : []),
        ...(canReorder
          ? [
              {
                label: 'Reorder',
                icon: 'reorder-three-outline' as const,
                onPress: () => setReordering(true),
              },
            ]
          : []),
        {
          label: 'Change cover',
          icon: 'image-outline',
          onPress: () => void pickArtworkImage().then((art) => art && setCover(art.path)),
        },
        ...(playlist.artwork
          ? [
              {
                label: 'Use song covers',
                icon: 'albums-outline' as const,
                onPress: () => void setCover(null),
              },
            ]
          : []),
        {
          label: 'Rename',
          icon: 'pencil-outline',
          onPress: () =>
            renamePlaylistFlow(playlist, async (name) => {
              await updatePlaylist(await openDb(), pid, { name });
              bumpLibrary();
            }),
        },
        {
          label: 'Delete playlist',
          icon: 'trash-outline',
          destructive: true,
          onPress: () => confirmDeletePlaylist(playlist, () => router.back()),
        },
      ],
    });
  };

  return (
    <CollectionScreen
      title={playlist?.name ?? ''}
      subtitle={smart ? 'Smart playlist' : undefined}
      onSubtitlePress={() => router.push(`/smart/${pid}`)}
      meta={tracks ? `${plural(list.length, 'song')} · ${fmtDuration(total)}` : undefined}
      tracks={list}
      loading={!tracks}
      cover={
        <Mosaic
          covers={covers}
          size="100%"
          seed={playlist?.name ?? ''}
          icon={smart ? 'sparkles' : 'musical-notes'}
          rounded={20}
        />
      }
      right={
        <View style={{ flexDirection: 'row' }}>
          {!smart && playlist && (
            <IconButton
              name="add"
              label="Add music to this playlist"
              onPress={() =>
                openImportSheet({ kind: 'playlist', playlistId: pid, name: playlist.name }, [
                  {
                    label: 'Add from library',
                    icon: 'library-outline',
                    onPress: () => router.push(`/pick/${pid}`),
                  },
                ])
              }
            />
          )}
          {canReorder && (
            <IconButton
              name="reorder-three-outline"
              label="Edit song order"
              onPress={() => setReordering(true)}
            />
          )}
          <IconButton name="ellipsis-horizontal" label="Playlist options" onPress={more} />
        </View>
      }
      entryActions={(t) =>
        openTrackActions(t, smart ? {} : { playlistId: pid, entryId: (t as PlaylistEntry).entryId })
      }
      empty={
        smart
          ? {
              icon: 'sparkles-outline',
              title: 'No songs match',
              action: { label: 'Edit rules', onPress: () => router.push(`/smart/${pid}`) },
            }
          : {
              icon: 'add-circle-outline',
              title: 'Empty playlist',
              action: {
                label: 'Add songs',
                icon: 'add',
                onPress: () => router.push(`/pick/${pid}`),
              },
            }
      }
    />
  );
}

function Reorder({ playlistId, onDone }: { playlistId: number; onDone: () => void }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const pad = useBottomPad();
  const { data } = useQuery((db) => manualEntries(db, playlistId), [playlistId]);
  const [items, setItems] = useState<PlaylistEntry[] | null>(null);
  const list = items ?? data ?? [];

  const save = async () => {
    await reorderEntries(
      await openDb(),
      playlistId,
      list.map((e) => e.entryId),
    );
    bumpLibrary();
    onDone();
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top }}>
      <View style={styles.bar}>
        <Button title="Cancel" kind="ghost" onPress={onDone} />
        <Txt variant="headline">Reorder</Txt>
        <Button title="Done" kind="ghost" onPress={() => void save()} />
      </View>
      <ReorderableList
        items={list}
        keyOf={(e) => String(e.entryId)}
        rowHeight={64}
        handleColor={colors.textTertiary}
        rowColor={colors.bg}
        contentStyle={{ paddingBottom: pad }}
        onReorder={(from, to) => {
          const next = list.slice();
          const [m] = next.splice(from, 1);
          next.splice(to, 0, m!);
          setItems(next);
        }}
        renderItem={(e) => (
          <View style={styles.row}>
            <Artwork uri={e.artwork} size={44} seed={e.album ?? e.title} />
            <View style={{ flex: 1 }}>
              <Txt variant="callout" numberOfLines={1} style={{ fontWeight: '600' }}>
                {e.title}
              </Txt>
              <Txt variant="subhead" tone="secondary" numberOfLines={1}>
                {e.artist}
              </Txt>
            </View>
          </View>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.sm,
    height: 52,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingLeft: layout.gutter,
    height: 64,
  },
});
