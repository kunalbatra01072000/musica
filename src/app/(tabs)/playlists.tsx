import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { View } from 'react-native';

import { listPlaylists, type PlaylistSummary } from '@/db/repos/playlists';
import { useQuery } from '@/hooks/useQuery';
import { space } from '@/theme/tokens';
import { ListRow } from '@/ui/items';
import { confirmDeletePlaylist, newPlaylistFlow } from '@/ui/playlistActions';
import { EmptyState, IconButton, Mosaic, plural, RowSkeletons } from '@/ui/primitives';
import { ScreenHeader, useBottomPad } from '@/ui/Screen';
import { showActions } from '@/ui/sheets';

function playlistActions(p: PlaylistSummary) {
  showActions({
    title: p.name,
    subtitle: p.type === 'smart' ? 'Smart playlist' : plural(p.trackCount, 'song'),
    actions: [
      p.type === 'smart'
        ? {
            label: 'Edit rules',
            icon: 'options-outline',
            onPress: () => router.push(`/smart/${p.id}`),
          }
        : {
            label: 'Add songs',
            icon: 'add-circle-outline',
            onPress: () => router.push(`/pick/${p.id}`),
          },
      {
        label: 'Delete',
        icon: 'trash-outline',
        destructive: true,
        onPress: () => confirmDeletePlaylist(p),
      },
    ],
  });
}

export default function Playlists() {
  const pad = useBottomPad();
  const { data, loading } = useQuery((db) => listPlaylists(db));
  return (
    <View style={{ flex: 1 }}>
      <ScreenHeader
        title="Playlists"
        right={<IconButton name="add" label="New playlist" filled onPress={newPlaylistFlow} />}
      />
      {loading ? (
        <RowSkeletons />
      ) : !data?.length ? (
        <EmptyState
          icon="musical-notes-outline"
          title="No playlists yet"
          action={{ label: 'New playlist', icon: 'add', onPress: newPlaylistFlow }}
          style={{ marginTop: 80 }}
        />
      ) : (
        <FlashList
          data={data}
          keyExtractor={(p) => String(p.id)}
          contentContainerStyle={{ paddingBottom: pad, paddingTop: space.xs }}
          renderItem={({ item }) => (
            <ListRow
              title={item.name}
              subtitle={`${item.type === 'smart' ? 'Smart · ' : ''}${plural(item.trackCount, 'song')}`}
              left={
                <Mosaic
                  covers={item.covers}
                  size={52}
                  seed={item.name}
                  icon={item.type === 'smart' ? 'sparkles' : 'musical-notes'}
                  rounded={10}
                />
              }
              onPress={() => router.push(`/playlist/${item.id}`)}
              onLongPress={() => playlistActions(item)}
            />
          )}
        />
      )}
    </View>
  );
}
