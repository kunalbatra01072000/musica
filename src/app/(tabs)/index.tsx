import { router } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';

import { listAlbums, type AlbumRow } from '@/db/repos/library';
import { useQuery } from '@/hooks/useQuery';
import { useImport } from '@/import/queue';
import { listCollections } from '@/playlists/collections';
import { layout, radius, space } from '@/theme/tokens';
import { openImportSheet } from '@/ui/actions';
import { AlbumTile } from '@/ui/items';
import {
  EmptyState,
  IconButton,
  Mosaic,
  PressableScale,
  SectionHeader,
  Skeleton,
  Txt,
} from '@/ui/primitives';
import { ScreenHeader, useBottomPad } from '@/ui/Screen';

/** A short music-flavoured title that suits the time of day; a fresh pick on each launch. */
const greeting = (now = new Date()) => {
  const h = now.getHours();
  const pool =
    h < 5
      ? ['After hours', 'Midnight mix', 'Night grooves']
      : h < 12
        ? ['Rise & rhythm', 'Morning tunes', 'Fresh beats']
        : h < 17
          ? ['Afternoon jams', 'Hit play', 'Keep it rolling']
          : h < 22
            ? ['Golden hour', 'Evening grooves', 'Wind-down tunes']
            : ['Night grooves', 'Midnight mix', 'Night spins'];
  const weekend = now.getDay() === 0 || now.getDay() === 6;
  const all = weekend && h >= 9 ? [...pool, 'Weekend groove', 'Turn it up'] : pool;
  return all[Math.floor(Math.random() * all.length)]!;
};

export default function Home() {
  const [title] = useState(() => greeting());
  const { width } = useWindowDimensions();
  const pad = useBottomPad();
  const importing = useImport((s) => s.running);
  const { data: collections, loading } = useQuery((db) => listCollections(db));
  const { data: recentAlbums } = useQuery((db) =>
    listAlbums(db, 'addedAt').then((a) => a.slice(0, 12)),
  );
  const { data: played } = useQuery((db) =>
    db.all<AlbumRow>(
      `SELECT al.id, al.title, aa.name AS albumArtist, al.year, al.artwork_path AS artwork, al.palette,
         MAX(t.last_played_at) AS lp, 0 AS trackCount, 0 AS duration, al.added_at AS addedAt, al.album_artist_id AS albumArtistId
       FROM albums al JOIN tracks t ON t.album_id = al.id LEFT JOIN artists aa ON aa.id = al.album_artist_id
       WHERE t.last_played_at IS NOT NULL GROUP BY al.id ORDER BY lp DESC LIMIT 12`,
    ),
  );

  const cardW = (width - layout.gutter * 2 - space.md) / 2;
  const tileW = Math.min(150, width * 0.38);
  const empty = !loading && !collections?.length && !importing;

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: pad }} showsVerticalScrollIndicator={false}>
      <ScreenHeader
        title={title}
        right={<IconButton name="add" label="Import music" filled onPress={() => openImportSheet()} />}
      />

      {empty && (
        <EmptyState
          icon="musical-notes"
          title="Bring your music"
          action={{ label: 'Import', icon: 'download-outline', onPress: () => openImportSheet() }}
          style={{ marginTop: 80 }}
        />
      )}

      {loading && (
        <View style={styles.grid}>
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} width={cardW} height={cardW + 44} rounded={radius.lg} />
          ))}
        </View>
      )}

      {!!played?.length && (
        <>
          <SectionHeader title="Jump back in" />
          <HorizontalAlbums albums={played} width={tileW} />
        </>
      )}

      {!!collections?.length && (
        <>
          <SectionHeader title="For you" />
          <View style={styles.grid}>
            {collections.map((c, i) => (
              <Animated.View
                key={c.key}
                entering={FadeInDown.delay(Math.min(i, 8) * 40)
                  .springify()
                  .damping(18)}
              >
                <PressableScale
                  style={{ width: cardW, gap: 8 }}
                  onPress={() => router.push(`/collection/${encodeURIComponent(c.key)}`)}
                >
                  <View>
                    <Mosaic
                      covers={c.covers}
                      size={cardW}
                      seed={c.key}
                      colors={c.covers.length >= 4 ? undefined : c.colors}
                      icon={c.icon as never}
                    />
                    {c.covers.length >= 4 && (
                      <View
                        style={[
                          StyleSheet.absoluteFill,
                          styles.mosaicShade,
                          { borderRadius: radius.lg },
                        ]}
                      />
                    )}
                  </View>
                  <View>
                    <Txt variant="callout" numberOfLines={1} style={{ fontWeight: '700' }}>
                      {c.title}
                    </Txt>
                    <Txt variant="subhead" tone="secondary" numberOfLines={1}>
                      {c.subtitle} · {c.count}
                    </Txt>
                  </View>
                </PressableScale>
              </Animated.View>
            ))}
          </View>
        </>
      )}

      {!!recentAlbums?.length && (
        <>
          <SectionHeader
            title="Recently added"
            action={{ label: 'All', onPress: () => router.push('/library?tab=albums') }}
          />
          <HorizontalAlbums albums={recentAlbums} width={tileW} />
        </>
      )}
    </ScrollView>
  );
}

function HorizontalAlbums({ albums, width }: { albums: AlbumRow[]; width: number }) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ paddingHorizontal: layout.gutter, gap: space.md }}
    >
      {albums.map((a) => (
        <AlbumTile
          key={a.id}
          album={a}
          width={width}
          onPress={() => router.push(`/album/${a.id}`)}
        />
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md, paddingHorizontal: layout.gutter },
  mosaicShade: { backgroundColor: 'rgba(0,0,0,0.08)' },
});
