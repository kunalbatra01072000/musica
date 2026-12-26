import { FlashList } from '@shopify/flash-list';
import { router } from 'expo-router';
import { View } from 'react-native';

import { openDb } from '@/db/client';
import {
  getPlaylist,
  listPlaylists,
  playlistTracks,
  type PlaylistSummary,
} from '@/db/repos/playlists';
import { listRecordings, listStudioAssets } from '@/db/repos/studio';
import { customRemixTracks } from '@/db/repos/remix';
import { WITH_PLAYS, useQuery } from '@/hooks/useQuery';
import { remixAvailable } from '@/remix/job';
import { useStudio } from '@/studio/model';
import { layout, space } from '@/theme/tokens';
import { DragToQueue, useDragLock } from '@/ui/albumDrag';
import { ListRow } from '@/ui/items';
import { confirmDeletePlaylist, newPlaylistFlow } from '@/ui/playlistActions';
import { Artwork, EmptyState, IconButton, Mosaic, plural, RowSkeletons } from '@/ui/primitives';
import { useHideMicOnScroll } from '@/ui/chrome';
import { ScreenHeader, useBottomPad } from '@/ui/Screen';
import { Tip } from '@/ui/TipCard';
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

/** Built in: your own remixes (not evolutions or album remixes), newest first. */
function RemixesRow() {
  const { data } = useQuery((db) => customRemixTracks(db), [], { on: WITH_PLAYS });
  const covers = [
    ...new Set((data ?? []).map((t) => t.artwork).filter((a): a is string => !!a)),
  ].slice(0, 4);
  return (
    <ListRow
      title="Remixes"
      subtitle={
        data?.length
          ? `${data.length} ${data.length === 1 ? 'remix' : 'remixes'}`
          : 'Pick songs and musica mixes them into one'
      }
      left={
        covers.length ? (
          <Artwork uri={covers[0]} size={52} seed="Remixes" rounded={10} />
        ) : (
          <Mosaic
            covers={[]}
            size={52}
            seed="Remixes"
            icon="color-wand"
            colors={['#7F5AF0', '#2CB67D']}
            rounded={10}
          />
        )
      }
      onPress={() => router.push(data?.length ? '/remixes' : '/remix/new')}
    />
  );
}

/** Studio mode: karaoke (songs ready to sing, getting ready) and your takes, listed first. */
function RecordingsRow() {
  const { data: recs } = useQuery((db) => listRecordings(db));
  const { data: ready } = useQuery((db) => listStudioAssets(db));
  return (
    <>
      <ListRow
        title="Karaoke"
        subtitle={`Studio \u00b7 ${plural(ready?.length ?? 0, 'song')} ready to sing`}
        left={
          <Mosaic
            covers={[
              ...new Set((ready ?? []).map((r) => r.artwork).filter((a): a is string => !!a)),
            ].slice(0, 4)}
            size={52}
            seed="Karaoke"
            icon="mic"
            colors={['#FFB800', '#FF3B30']}
            rounded={10}
          />
        }
        onPress={() => router.push('/karaoke')}
      />
      <ListRow
        title="My recordings"
        subtitle={`Studio · ${plural(recs?.length ?? 0, 'recording')}`}
        left={
          <Mosaic
            covers={[
              ...new Set((recs ?? []).map((r) => r.artwork).filter((a): a is string => !!a)),
            ].slice(0, 4)}
            size={52}
            seed="My recordings"
            icon="mic"
            colors={['#FF416C', '#8E2DE2']}
            rounded={10}
          />
        }
        onPress={() => router.push('/recordings')}
      />
    </>
  );
}

export default function Playlists() {
  const pad = useBottomPad();
  const hideMic = useHideMicOnScroll();
  const studio = useStudio((s) => s.enabled);
  const lifted = useDragLock();
  const { data, loading } = useQuery((db) => listPlaylists(db), [], { on: WITH_PLAYS });
  return (
    <View style={{ flex: 1 }}>
      <ScreenHeader
        title="Playlists"
        right={<IconButton name="add" label="New playlist" filled onPress={newPlaylistFlow} />}
      />
      {loading ? (
        <RowSkeletons />
      ) : !data?.length && !studio ? (
        <EmptyState
          icon="musical-notes-outline"
          title="No playlists yet"
          action={{ label: 'New playlist', icon: 'add', onPress: newPlaylistFlow }}
          style={{ marginTop: 80 }}
        />
      ) : (
        <FlashList
          onScroll={hideMic}
          scrollEventThrottle={32}
          data={data ?? []}
          scrollEnabled={!lifted}
          ListHeaderComponent={
            <>
              {(data?.length ?? 0) > 0 && (
                <Tip
                  id="dragToPlayer"
                  style={{ marginHorizontal: layout.gutter, marginBottom: space.sm }}
                />
              )}
              {remixAvailable() && <RemixesRow />}
              {studio ? <RecordingsRow /> : null}
            </>
          }
          keyExtractor={(p) => String(p.id)}
          contentContainerStyle={{ paddingBottom: pad, paddingTop: space.xs }}
          renderItem={({ item }) => (
            <DragToQueue
              onLongPress={() => playlistActions(item)}
              source={() => ({
                title: item.name,
                subtitle: plural(item.trackCount, 'song'),
                artwork: item.artwork,
                covers: item.covers,
                icon: item.type === 'smart' ? 'sparkles' : 'musical-notes',
                load: async () => {
                  const db = await openDb();
                  const p = await getPlaylist(db, item.id);
                  return p ? playlistTracks(db, p) : [];
                },
              })}
            >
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
              />
            </DragToQueue>
          )}
        />
      )}
    </View>
  );
}
