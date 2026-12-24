import { router, useLocalSearchParams } from 'expo-router';

import { openDb } from '@/db/client';
import { createPlaylist } from '@/db/repos/playlists';
import { useQuery, WITH_PLAYS } from '@/hooks/useQuery';
import { collectionFromKey, collectionTracks } from '@/playlists/collections';
import { bumpLibrary } from '@/store/library';
import { toast } from '@/store/toast';
import { EmptyState, fmtDuration, IconButton, Mosaic, plural } from '@/ui/primitives';
import { CollectionScreen } from '@/ui/Screen';
import { showActions } from '@/ui/sheets';

export default function CollectionDetail() {
  const { key } = useLocalSearchParams<{ key: string }>();
  const c = collectionFromKey(decodeURIComponent(key ?? ''));
  const { data: tracks } = useQuery(
    (db) => (c ? collectionTracks(db, c) : Promise.resolve([])),
    [key],
    { on: WITH_PLAYS },
  );

  if (!c) return <EmptyState icon="sparkles-outline" title="Not found" style={{ flex: 1 }} />;
  const total = (tracks ?? []).reduce((n, t) => n + t.duration, 0);

  return (
    <CollectionScreen
      title={c.title}
      subtitle={c.subtitle}
      meta={tracks ? `${plural(tracks.length, 'song')} · ${fmtDuration(total)}` : undefined}
      tint={`${c.colors[0]}66`}
      tracks={tracks ?? []}
      loading={!tracks}
      cover={
        <Mosaic
          covers={[]}
          size="100%"
          seed={c.key}
          colors={c.colors}
          icon={c.icon as never}
          rounded={20}
        />
      }
      empty={{ icon: c.icon as never, title: 'Nothing here yet' }}
      right={
        <IconButton
          name="ellipsis-horizontal"
          label="Options"
          onPress={() =>
            showActions({
              title: c.title,
              subtitle: c.subtitle,
              actions: [
                {
                  label: 'Save as smart playlist',
                  icon: 'sparkles-outline',
                  onPress: async () => {
                    const id = await createPlaylist(await openDb(), c.title, 'smart', c.rules);
                    bumpLibrary();
                    toast('Saved to Playlists', 'checkmark-circle');
                    router.push(`/playlist/${id}`);
                  },
                },
              ],
            })
          }
        />
      }
    />
  );
}
