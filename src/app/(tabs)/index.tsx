import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';

import { listAlbums, type AlbumRow } from '@/db/repos/library';
import { useQuery, WITH_PLAYS } from '@/hooks/useQuery';
import { useImport } from '@/import/queue';
import { listCollections, listMoods } from '@/playlists/collections';
import { fmtListening, hasWrapped, overview, periodRange, rangeFor } from '@/stats/stats';
import { KaraokeShelf } from '@/studio/ui/KaraokeShelf';
import { RemixShelf } from '@/remix/ui/RemixShelf';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space } from '@/theme/tokens';
import { openAlbumActions, openImportSheet } from '@/ui/actions';
import { useDragLock } from '@/ui/albumDrag';
import { AlbumTile } from '@/ui/items';
import { MoodRow } from '@/ui/MoodRow';
import {
  EmptyState,
  IconButton,
  Mosaic,
  plural,
  PressableScale,
  SectionHeader,
  Skeleton,
  Txt,
} from '@/ui/primitives';
import { useHideMicOnScroll } from '@/ui/chrome';
import { ScreenHeader, useBottomPad } from '@/ui/Screen';
import { Tip } from '@/ui/TipCard';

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
  const { colors } = useTheme();
  const pad = useBottomPad();
  const hideMic = useHideMicOnScroll();
  const lifted = useDragLock();
  const importing = useImport((s) => s.running);
  const { data: collections, loading } = useQuery((db) => listCollections(db), [], {
    on: WITH_PLAYS,
  });
  const { data: moods } = useQuery((db) => listMoods(db));
  const { data: recentAlbums } = useQuery((db) => listAlbums(db, 'addedAt', 12));
  const { data: played } = useQuery((db) =>
    db.all<AlbumRow>(
      `SELECT al.id, al.title, aa.name AS albumArtist, al.year, al.artwork_path AS artwork, al.palette,
         MAX(t.last_played_at) AS lp, 0 AS trackCount, 0 AS duration, al.added_at AS addedAt, al.album_artist_id AS albumArtistId
       FROM albums al JOIN tracks t ON t.album_id = al.id LEFT JOIN artists aa ON aa.id = al.album_artist_id
       WHERE t.last_played_at IS NOT NULL GROUP BY al.id ORDER BY lp DESC LIMIT 12`,
      ),
    [],
    { on: WITH_PLAYS },
  );

  const cardW = (width - layout.gutter * 2 - space.md) / 2;
  const tileW = Math.min(150, width * 0.38);
  const empty = !loading && !collections?.length && !importing;
  const { data: listening } = useQuery(async (db) => {
    const week = await overview(db, rangeFor('week'));
    const now = new Date();
    // Wrapped season: December shows this year, January shows last year.
    const wrapYear = now.getMonth() === 11 ? now.getFullYear() : now.getMonth() === 0 ? now.getFullYear() - 1 : null;
    const wrap = wrapYear && (await hasWrapped(db, periodRange(String(wrapYear))!)) ? wrapYear : null;
    return { week, wrap };
  }, [], { on: WITH_PLAYS });

  return (
    <ScrollView
      onScroll={hideMic}
      scrollEventThrottle={32}
      scrollEnabled={!lifted}
      contentContainerStyle={{ paddingBottom: pad }}
      showsVerticalScrollIndicator={false}
    >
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

      {!empty && !loading && (
        <Tip id="mic" style={{ marginHorizontal: layout.gutter, marginBottom: space.md }} />
      )}

      {loading && (
        <View style={styles.grid}>
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} width={cardW} height={cardW + 44} rounded={radius.lg} />
          ))}
        </View>
      )}

      {listening?.wrap && (
        <PressableScale
          style={styles.banner}
          onPress={() => router.push(`/wrapped/${listening.wrap}`)}
        >
          <LinearGradient
            colors={['#6B4EFF', '#E5484D']}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.bannerInner}
          >
            <Ionicons name="sparkles" size={24} color="#fff" />
            <View style={{ flex: 1 }}>
              <Txt variant="headline" tone="white">
                Your {listening.wrap} Wrapped
              </Txt>
              <Txt variant="subhead" tone="white" style={{ opacity: 0.85 }}>
                Your year in music is ready
              </Txt>
            </View>
            <Ionicons name="chevron-forward" size={18} color="#fff" />
          </LinearGradient>
        </PressableScale>
      )}

      {!!listening?.week.plays && (
        <PressableScale style={styles.banner} onPress={() => router.push('/stats')}>
          <View style={[styles.bannerInner, { backgroundColor: colors.surface }]}>
            <View style={[styles.statIcon, { backgroundColor: colors.accentSoft }]}>
              <Ionicons name="stats-chart" size={18} color={colors.accent} />
            </View>
            <View style={{ flex: 1 }}>
              <Txt variant="callout" style={{ fontWeight: '700' }}>
                {fmtListening(listening.week.seconds)} this week
              </Txt>
              <Txt variant="subhead" tone="secondary">
                {plural(listening.week.tracks, 'song')} · {plural(listening.week.artists, 'artist')}
              </Txt>
            </View>
            <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
          </View>
        </PressableScale>
      )}

      {!!moods?.length && <MoodRow moods={moods} />}

      <KaraokeShelf tile={tileW} />

      <RemixShelf tile={tileW} />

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
  const lifted = useDragLock();
  return (
    <ScrollView
      horizontal
      scrollEnabled={!lifted}
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ paddingHorizontal: layout.gutter, gap: space.md }}
    >
      {albums.map((a) => (
        <AlbumTile
          key={a.id}
          album={a}
          width={width}
          draggable
          onPress={() => router.push(`/album/${a.id}`)}
          onLongPress={() => void openAlbumActions(a)}
        />
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md, paddingHorizontal: layout.gutter },
  mosaicShade: { backgroundColor: 'rgba(0,0,0,0.08)' },
  banner: { marginHorizontal: layout.gutter, marginTop: space.md },
  bannerInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: space.lg,
    borderRadius: radius.xl,
  },
  statIcon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
});
