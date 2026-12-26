import { Ionicons } from '@expo/vector-icons';
import { FlashList } from '@shopify/flash-list';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
  BackHandler,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import Animated, { FadeIn, SlideInDown, SlideOutDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { create } from 'zustand';

import {
  type AlbumSort,
  listAlbums,
  listArtists,
  listGenres,
  listTracks,
  type TrackRow,
  type TrackSort,
} from '@/db/repos/library';
import { useQuery, WITH_PLAYS } from '@/hooks/useQuery';
import { playTracks } from '@/player/engine';
import { useCurrentTrack, usePlayer } from '@/player/store';
import { shufflePlay } from '@/radio/start';
import { remixSongs } from '@/remix/start';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space } from '@/theme/tokens';
import {
  addTracksToPlaylist,
  bulkAddGenre,
  deleteTracksFlow,
  openAlbumActions,
  openImportSheet,
  newAlbumFlow,
  newArtistFlow,
  openArtistActions,
  openTrackActions,
  queueNext,
  toggleFavorite,
} from '@/ui/actions';
import { DragToAlbum, useAlbumDrag, useDragLock } from '@/ui/albumDrag';
import { openMoveToAlbum } from '@/ui/albumMove';
import { AlbumTile, GenreTile, ListRow, PinBadge, SwipeRow, TrackItem } from '@/ui/items';
import {
  Artwork,
  Chip,
  EmptyState,
  Glass,
  IconButton,
  type IconName,
  plural,
  PressableScale,
  RowSkeletons,
  Txt,
} from '@/ui/primitives';
import { useHideMicOnScroll } from '@/ui/chrome';
import { ScreenHeader, useBottomPad } from '@/ui/Screen';
import { Tip } from '@/ui/TipCard';
import { showActions } from '@/ui/sheets';

type Tab = 'songs' | 'albums' | 'artists' | 'genres';
const TABS: { key: Tab; label: string }[] = [
  { key: 'songs', label: 'Songs' },
  { key: 'albums', label: 'Albums' },
  { key: 'artists', label: 'Artists' },
  { key: 'genres', label: 'Genres' },
];

type AlbumShow = 'all' | 'albums' | 'singles';
const usePrefs = create<{
  songSort: TrackSort;
  albumSort: AlbumSort;
  lovedOnly: boolean;
  albumShow: AlbumShow;
}>(() => ({
  songSort: 'title',
  albumSort: 'title',
  lovedOnly: false,
  albumShow: 'all',
}));
const ALBUM_SHOWS: { key: AlbumShow; label: string }[] = [
  { key: 'all', label: 'Albums, singles & EPs' },
  { key: 'albums', label: 'Only albums' },
  { key: 'singles', label: 'Only singles & EPs' },
];

const SONG_SORTS: { key: TrackSort; label: string }[] = [
  { key: 'title', label: 'Title' },
  { key: 'artist', label: 'Artist' },
  { key: 'album', label: 'Album' },
  { key: 'addedAt', label: 'Recently added' },
  { key: 'playCount', label: 'Most played' },
  { key: 'year', label: 'Year' },
];
const ALBUM_SORTS: { key: AlbumSort; label: string }[] = [
  { key: 'title', label: 'Title' },
  { key: 'artist', label: 'Artist' },
  { key: 'year', label: 'Year' },
  { key: 'addedAt', label: 'Recently added' },
];

export default function Library() {
  const params = useLocalSearchParams<{ tab?: Tab }>();
  const [tab, setTab] = useState<Tab>(params.tab ?? 'songs');
  // Follow deep links like /library?tab=albums (adjust state during render, not in an effect).
  const [lastParam, setLastParam] = useState(params.tab);
  if (params.tab !== lastParam) {
    setLastParam(params.tab);
    if (params.tab) setTab(params.tab);
  }

  const openSort = () => {
    const p = usePrefs.getState();
    if (tab === 'songs')
      showActions({
        title: 'Sort songs',
        actions: [
          ...SONG_SORTS.map((s) => ({
            label: s.label,
            icon: 'swap-vertical' as IconName,
            selected: p.songSort === s.key,
            onPress: () => usePrefs.setState({ songSort: s.key }),
          })),
          {
            label: p.lovedOnly ? 'Show all songs' : 'Only loved',
            icon: (p.lovedOnly ? 'heart-dislike-outline' : 'heart-outline') as IconName,
            onPress: () => usePrefs.setState({ lovedOnly: !p.lovedOnly }),
          },
        ],
      });
    else if (tab === 'albums')
      showActions({
        title: 'Sort albums',
        actions: [
          ...ALBUM_SORTS.map((s) => ({
            label: s.label,
            icon: 'swap-vertical' as IconName,
            selected: p.albumSort === s.key,
            onPress: () => usePrefs.setState({ albumSort: s.key }),
          })),
          ...ALBUM_SHOWS.map((s) => ({
            label: s.label,
            icon: (s.key === 'singles' ? 'disc-outline' : 'albums-outline') as IconName,
            selected: p.albumShow === s.key,
            onPress: () => usePrefs.setState({ albumShow: s.key }),
          })),
        ],
      });
  };

  return (
    <View style={{ flex: 1 }}>
      <ScreenHeader
        title="Library"
        right={
          <>
            {(tab === 'songs' || tab === 'albums') && (
              <IconButton name="swap-vertical" label="Sort" filled onPress={openSort} />
            )}
            <IconButton name="add" label="Import music" filled onPress={() => openImportSheet()} />
          </>
        }
      />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ flexGrow: 0 }}
        contentContainerStyle={styles.chips}
      >
        {TABS.map((t) => (
          <Chip key={t.key} label={t.label} active={tab === t.key} onPress={() => setTab(t.key)} />
        ))}
      </ScrollView>
      <Animated.View key={tab} entering={FadeIn.duration(180)} style={{ flex: 1 }}>
        {tab === 'songs' && <Songs />}
        {tab === 'albums' && <Albums />}
        {tab === 'artists' && <Artists />}
        {tab === 'genres' && <Genres />}
      </Animated.View>
    </View>
  );
}

function Songs() {
  const { colors } = useTheme();
  const pad = useBottomPad();
  const hideMic = useHideMicOnScroll();
  const sort = usePrefs((s) => s.songSort);
  const lovedOnly = usePrefs((s) => s.lovedOnly);
  const { data, loading } = useQuery(
    (db) => listTracks(db, sort, { favoritesOnly: lovedOnly }),
    [sort, lovedOnly],
    // Only the play-ordered sorts change when a song is played.
    { on: sort === 'playCount' ? WITH_PLAYS : undefined },
  );
  const current = useCurrentTrack();
  const playing = usePlayer((s) => s.playing);
  const [selected, setSelected] = useState<Set<number> | null>(null);
  const lifted = useAlbumDrag((s) => s.lifted);
  const tracks = data ?? [];
  // Stable unless one of these changes, so FlashList doesn't re-render every row on each render.
  const extra = useMemo(() => [selected, current?.id, playing], [selected, current?.id, playing]);

  useEffect(() => {
    if (!selected) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setSelected(null);
      return true;
    });
    return () => sub.remove();
  }, [selected]);

  const toggle = (id: number) =>
    setSelected((s) => {
      const n = new Set(s ?? []);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  if (loading) return <RowSkeletons />;
  if (!tracks.length)
    return lovedOnly ? (
      <EmptyState icon="heart-outline" title="No loved songs yet" style={{ marginTop: 60 }} />
    ) : (
      <EmptyState
        icon="musical-notes"
        title="No songs yet"
        action={{ label: 'Import', onPress: () => openImportSheet() }}
        style={{ marginTop: 60 }}
      />
    );

  const ctx = lovedOnly ? 'Loved' : 'Songs';
  return (
    <View style={{ flex: 1 }}>
      <FlashList
        onScroll={hideMic}
        scrollEventThrottle={32}
        data={tracks}
        keyExtractor={(t) => String(t.id)}
        extraData={extra}
        scrollEnabled={!lifted}
        contentContainerStyle={{ paddingBottom: pad + (selected ? 80 : 0) }}
        ListHeaderComponent={
          <View>
          {!selected && <Tip id="songSwipe" style={styles.tip} />}
          <View style={styles.listHeader}>
            {selected ? (
              <>
                <Txt variant="callout" tone="secondary">
                  {selected.size} selected
                </Txt>
                <View style={{ flexDirection: 'row', gap: space.lg }}>
                  <Pressable
                    onPress={() =>
                      setSelected(
                        new Set(selected.size === tracks.length ? [] : tracks.map((t) => t.id)),
                      )
                    }
                  >
                    <Txt variant="callout" tone="accent">
                      {selected.size === tracks.length ? 'None' : 'All'}
                    </Txt>
                  </Pressable>
                  <Pressable onPress={() => setSelected(null)}>
                    <Txt variant="callout" tone="accent" style={{ fontWeight: '700' }}>
                      Done
                    </Txt>
                  </Pressable>
                </View>
              </>
            ) : (
              <>
                <PressableScale
                  style={[styles.shuffle, { backgroundColor: colors.accentSoft }]}
                  onPress={() => void shufflePlay(tracks, ctx)}
                  hapticOnPress
                >
                  <Ionicons name="shuffle" size={16} color={colors.accent} />
                  <Txt variant="subhead" tone="accent" style={{ fontWeight: '700' }}>
                    Shuffle
                  </Txt>
                </PressableScale>
                <Txt variant="subhead" tone="tertiary">
                  {plural(tracks.length, 'song')}
                </Txt>
                <Pressable onPress={() => setSelected(new Set())} hitSlop={8}>
                  <Txt variant="callout" tone="accent">
                    Select
                  </Txt>
                </Pressable>
              </>
            )}
          </View>
          </View>
        }
        renderItem={({ item, index }) => (
          <SwipeRow
            enabled={!selected}
            left={{
              icon: 'return-down-forward',
              color: colors.accent,
              onTrigger: () => void queueNext([item]),
            }}
            right={{
              icon: item.favorite ? 'heart-dislike' : 'heart',
              color: '#E5484D',
              onTrigger: () => void toggleFavorite([item.id], !item.favorite),
            }}
          >
            <DragToAlbum
              ids={() => (selected?.has(item.id) ? [...selected] : [item.id])}
              onLongPress={() => (selected ? toggle(item.id) : setSelected(new Set([item.id])))}
            >
              <TrackItem
                track={item}
                active={current?.id === item.id}
                playing={playing}
                selecting={!!selected}
                selected={selected?.has(item.id)}
                onPress={() =>
                  selected ? toggle(item.id) : void playTracks(tracks, index, { context: ctx })
                }
                onMore={() => openTrackActions(item)}
              />
            </DragToAlbum>
          </SwipeRow>
        )}
      />
      {selected && selected.size > 0 && (
        <SelectionBar ids={[...selected]} tracks={tracks} onDone={() => setSelected(null)} />
      )}
    </View>
  );
}

function SelectionBar({
  ids,
  tracks,
  onDone,
}: {
  ids: number[];
  tracks: TrackRow[];
  onDone: () => void;
}) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  // Sit above the mini player when something is queued.
  const hasQueue = usePlayer((s) => s.queue.length > 0);
  const chosen = tracks.filter((t) => ids.includes(t.id));
  const allLoved = chosen.every((t) => t.favorite);
  const items: { icon: IconName; label: string; onPress: () => void }[] = [
    {
      icon: 'return-down-forward',
      label: 'Next',
      onPress: () => void queueNext(chosen).then(onDone),
    },
    { icon: 'add-circle-outline', label: 'Playlist', onPress: () => void addTracksToPlaylist(ids) },
    {
      icon: 'color-wand-outline',
      label: 'Remix',
      onPress: () => {
        remixSongs(ids);
        onDone();
      },
    },
    {
      icon: allLoved ? 'heart-dislike-outline' : 'heart-outline',
      label: allLoved ? 'Unlove' : 'Love',
      onPress: () => void toggleFavorite(ids, !allLoved).then(onDone),
    },
    { icon: 'pricetag-outline', label: 'Genre', onPress: () => bulkAddGenre(ids, onDone) },
    // Move to an album, or release each song as a single.
    { icon: 'albums-outline', label: 'Album', onPress: () => void openMoveToAlbum(ids) },
    {
      icon: 'create-outline',
      label: 'Edit',
      onPress: () => router.push({ pathname: '/edit/track', params: { ids: ids.join(',') } }),
    },
    { icon: 'trash-outline', label: 'Delete', onPress: () => deleteTracksFlow(ids, onDone) },
  ];
  return (
    <Animated.View
      entering={SlideInDown.springify().damping(20)}
      exiting={SlideOutDown.duration(160)}
      style={[
        styles.selBar,
        {
          bottom:
            insets.bottom +
            layout.tabBarHeight +
            space.sm +
            (hasQueue ? layout.miniPlayerHeight + space.sm : 0),
        },
      ]}
    >
      <Glass style={[styles.selInner, { borderColor: colors.separator }]}>
        {items.map((it) => (
          <Pressable
            key={it.label}
            onPress={it.onPress}
            style={styles.selItem}
            accessibilityRole="button"
            accessibilityLabel={it.label}
          >
            <Ionicons
              name={it.icon}
              size={21}
              color={it.label === 'Delete' ? colors.danger : colors.text}
            />
            <Txt
              variant="caption"
              tone={it.label === 'Delete' ? 'danger' : 'secondary'}
              style={{ letterSpacing: 0 }}
            >
              {it.label}
            </Txt>
          </Pressable>
        ))}
      </Glass>
    </Animated.View>
  );
}

function Albums() {
  const { width } = useWindowDimensions();
  const lifted = useDragLock();
  const pad = useBottomPad();
  const hideMic = useHideMicOnScroll();
  const sort = usePrefs((s) => s.albumSort);
  const show = usePrefs((s) => s.albumShow);
  const { data: all, loading } = useQuery((db) => listAlbums(db, sort), [sort]);
  const data =
    show === 'all' ? all : all?.filter((a) => (a.releaseType === 'album') === (show === 'albums'));
  const tileW = (width - layout.gutter * 2 - space.lg) / 2;
  if (loading) return <RowSkeletons />;
  if (!data?.length)
    return all?.length ? (
      <EmptyState
        icon="disc-outline"
        title={show === 'singles' ? 'No singles or EPs' : 'No albums, only singles and EPs'}
        action={{
          label: 'Show everything',
          icon: 'albums-outline',
          onPress: () => usePrefs.setState({ albumShow: 'all' }),
        }}
        style={{ marginTop: 60 }}
      />
    ) : (
      <EmptyState
        icon="disc-outline"
        title="No albums yet"
        action={{ label: 'New album', icon: 'add', onPress: newAlbumFlow }}
        style={{ marginTop: 60 }}
      />
    );
  return (
    <FlashList
      onScroll={hideMic}
      scrollEventThrottle={32}
      data={data}
      numColumns={2}
      scrollEnabled={!lifted}
      keyExtractor={(a) => String(a.id)}
      ListHeaderComponent={<NewButton label="New album" onPress={newAlbumFlow} />}
      contentContainerStyle={{
        paddingHorizontal: layout.gutter,
        paddingBottom: pad,
        paddingTop: space.sm,
      }}
      renderItem={({ item, index }) => (
        <View
          style={{
            paddingBottom: space.xl,
            paddingLeft: index % 2 ? space.lg / 2 : 0,
            paddingRight: index % 2 ? 0 : space.lg / 2,
          }}
        >
          <AlbumTile
            album={item}
            width={tileW}
            showPin
            draggable
            onPress={() => router.push(`/album/${item.id}`)}
            onLongPress={() => void openAlbumActions(item)}
          />
        </View>
      )}
    />
  );
}

function Artists() {
  const pad = useBottomPad();
  const hideMic = useHideMicOnScroll();
  const { data, loading } = useQuery((db) => listArtists(db));
  if (loading) return <RowSkeletons />;
  if (!data?.length)
    return (
      <EmptyState
        icon="person-outline"
        title="No artists yet"
        action={{ label: 'New artist', icon: 'add', onPress: newArtistFlow }}
        style={{ marginTop: 60 }}
      />
    );
  return (
    <FlashList
      onScroll={hideMic}
      scrollEventThrottle={32}
      data={data}
      keyExtractor={(a) => String(a.id)}
      ListHeaderComponent={
        <View style={{ paddingHorizontal: layout.gutter, paddingTop: space.sm }}>
          <NewButton label="New artist" onPress={newArtistFlow} />
        </View>
      }
      contentContainerStyle={{ paddingBottom: pad }}
      renderItem={({ item }) => (
        <ListRow
          title={item.name}
          subtitle={`${item.pinnedAt ? 'Pinned · ' : ''}${plural(item.albumCount, 'album')} · ${plural(item.trackCount, 'song')}`}
          left={
            <View>
              <Artwork uri={item.artwork} size={48} seed={item.name} rounded={24} icon="person" />
              {!!item.pinnedAt && <PinBadge round />}
            </View>
          }
          onPress={() => router.push(`/artist/${item.id}`)}
          onLongPress={() => openArtistActions(item)}
        />
      )}
    />
  );
}

/** Accent pill that starts creating something new (an album or an artist). */
function NewButton({ label, onPress }: { label: string; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <PressableScale
      style={[
        styles.shuffle,
        { backgroundColor: colors.accentSoft, alignSelf: 'flex-start', marginBottom: space.lg },
      ]}
      onPress={onPress}
      hapticOnPress
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Ionicons name="add" size={16} color={colors.accent} />
      <Txt variant="subhead" tone="accent" style={{ fontWeight: '700' }}>
        {label}
      </Txt>
    </PressableScale>
  );
}

function Genres() {
  const { width } = useWindowDimensions();
  const pad = useBottomPad();
  const hideMic = useHideMicOnScroll();
  const { data, loading } = useQuery((db) => listGenres(db));
  const w = (width - layout.gutter * 2 - space.md) / 2;
  const genres = useMemo(() => data ?? [], [data]);
  if (loading) return <RowSkeletons />;
  if (!genres.length)
    return <EmptyState icon="pricetags-outline" title="No genres yet" style={{ marginTop: 60 }} />;
  return (
    <ScrollView
      onScroll={hideMic}
      scrollEventThrottle={32}
      contentContainerStyle={[styles.genreGrid, { paddingBottom: pad }]}
    >
      {genres.map((g) => (
        <GenreTile
          key={g.id}
          name={g.name}
          count={g.trackCount}
          width={w}
          onPress={() => router.push(`/genre/${g.id}`)}
        />
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  chips: { gap: space.sm, paddingHorizontal: layout.gutter, paddingBottom: space.md },
  tip: { marginHorizontal: layout.gutter, marginBottom: space.sm },
  listHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: layout.gutter,
    paddingVertical: space.sm,
  },
  shuffle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    height: 32,
    borderRadius: radius.full,
  },
  selBar: { position: 'absolute', left: space.md, right: space.md },
  selInner: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    paddingVertical: 10,
    borderRadius: radius.xl,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
  },
  selItem: { alignItems: 'center', gap: 3, minWidth: 40 },
  genreGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.md,
    paddingHorizontal: layout.gutter,
    paddingTop: space.sm,
  },
});
