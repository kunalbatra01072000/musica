import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import {
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

import {
  isRemixRow,
  listGenres,
  search,
  type SearchResults,
  type TrackRow,
  withoutRemixes,
} from '@/db/repos/library';
import { useQuery } from '@/hooks/useQuery';
import { type Mood, moodFromText, MOODS } from '@/mood/moods';
import { playMood } from '@/mood/play';
import { playTracks } from '@/player/engine';
import { usePlayer } from '@/player/store';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space, type as typeScale } from '@/theme/tokens';
import { openAlbumActions, openTrackActions, queueNext, toggleFavorite } from '@/ui/actions';
import { useDragLock } from '@/ui/albumDrag';
import { AlbumTile, GenreTile, ListRow, SwipeRow, TrackItem } from '@/ui/items';
import {
  Artwork,
  Chip,
  EmptyState,
  plural,
  PressableScale,
  SectionHeader,
  Txt,
} from '@/ui/primitives';
import { useHideMicOnScroll } from '@/ui/chrome';
import { ScreenHeader, useBottomPad } from '@/ui/Screen';

export default function Search() {
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const pad = useBottomPad();
  const hideMic = useHideMicOnScroll();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const lifted = useDragLock();
  // Long sections show their first few until "See all" (they aren't virtualised).
  const [open, setOpen] = useState<Partial<Record<string, boolean>>>({});
  const capped = <T,>(key: string, items: T[], cap: number) => ({
    items: open[key] ? items : items.slice(0, cap),
    action:
      items.length > cap
        ? {
            label: open[key] ? 'Less' : 'See all',
            onPress: () => setOpen((o) => ({ ...o, [key]: !o[key] })),
          }
        : undefined,
  });

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q), 140);
    return () => clearTimeout(t);
  }, [q]);

  const { data: results } = useQuery<SearchResults | null>(
    (db) => (debounced.trim() ? search(db, debounced) : Promise.resolve(null)),
    [debounced],
  );
  const { data: genres } = useQuery((db) => listGenres(db));
  const hasResults =
    !!results &&
    (results.tracks.length ||
      results.albums.length ||
      results.artists.length ||
      results.genres.length);
  const tileW = (width - layout.gutter * 2 - space.md) / 2;
  const mood = debounced.trim() ? moodFromText(debounced) : null;
  const browse = capped('browse', genres ?? [], 12);
  const albums = capped('albums', results?.albums ?? [], 20);
  const artists = capped('artists', results?.artists ?? [], 6);
  const genreHits = capped('genres', results?.genres ?? [], 8);

  return (
    <View style={{ flex: 1 }}>
      <ScreenHeader title="Search" />
      <View style={[styles.box, { backgroundColor: colors.fill }]}>
        <Ionicons name="search" size={18} color={colors.textSecondary} />
        <TextInput
          value={q}
          onChangeText={setQ}
          placeholder="Songs, albums, artists"
          placeholderTextColor={colors.textTertiary}
          style={[typeScale.body, { flex: 1, color: colors.text, paddingVertical: 0 }]}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          clearButtonMode="never"
          accessibilityLabel="Search"
        />
        {!!q && (
          <Pressable onPress={() => setQ('')} hitSlop={10} accessibilityLabel="Clear search">
            <Ionicons name="close-circle" size={18} color={colors.textTertiary} />
          </Pressable>
        )}
      </View>

      <ScrollView
        onScroll={hideMic}
        scrollEventThrottle={32}
        scrollEnabled={!lifted}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: pad }}
      >
        {!debounced.trim() ? (
          <>
            <SectionHeader title="Moods" />
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ paddingHorizontal: layout.gutter, gap: space.sm }}
            >
              {MOODS.map((m) => (
                <Chip
                  key={m.id}
                  label={m.title}
                  icon={m.icon}
                  onPress={() => router.push(`/collection/${encodeURIComponent(`mood-${m.id}`)}`)}
                />
              ))}
            </ScrollView>
            {genres?.length ? (
              <>
                <SectionHeader title="Browse" action={browse.action} />
                <View style={styles.grid}>
                  {browse.items.map((g) => (
                    <GenreTile
                      key={g.id}
                      name={g.name}
                      width={tileW}
                      onPress={() => router.push(`/genre/${g.id}`)}
                    />
                  ))}
                </View>
              </>
            ) : null}
          </>
        ) : !results ? null : !hasResults && !mood ? (
          <EmptyState
            icon="search"
            title={`No results for “${debounced.trim()}”`}
            style={{ marginTop: 60 }}
          />
        ) : (
          <Animated.View entering={FadeIn.duration(150)}>
            {mood && <MoodBanner mood={mood} />}
            {results.tracks.length > 0 && (
              <>
                <SectionHeader title="Songs" />
                {results.tracks.slice(0, 8).map((t) => (
                  <SearchTrackRow
                    key={t.id}
                    track={t}
                    onPress={() => {
                      Keyboard.dismiss();
                      // A remix plays on its own; a song plays on through the other songs found.
                      const list = isRemixRow(t) ? [t] : withoutRemixes(results.tracks);
                      void playTracks(list, Math.max(0, list.indexOf(t)), {
                        context: `“${debounced.trim()}”`,
                      });
                    }}
                  />
                ))}
              </>
            )}
            {results.albums.length > 0 && (
              <>
                <SectionHeader title="Albums" action={albums.action} />
                <ScrollView
                  horizontal
                  scrollEnabled={!lifted}
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ paddingHorizontal: layout.gutter, gap: space.md }}
                >
                  {albums.items.map((a) => (
                    <AlbumTile
                      key={a.id}
                      album={a}
                      width={136}
                      draggable
                      onPress={() => router.push(`/album/${a.id}`)}
                      onLongPress={() => void openAlbumActions(a)}
                    />
                  ))}
                </ScrollView>
              </>
            )}
            {results.artists.length > 0 && (
              <>
                <SectionHeader title="Artists" action={artists.action} />
                {artists.items.map((a) => (
                  <ListRow
                    key={a.id}
                    title={a.name}
                    subtitle={plural(a.trackCount, 'song')}
                    left={
                      <Artwork uri={a.artwork} size={48} seed={a.name} rounded={24} icon="person" />
                    }
                    onPress={() => router.push(`/artist/${a.id}`)}
                  />
                ))}
              </>
            )}
            {results.genres.length > 0 && (
              <>
                <SectionHeader title="Genres" action={genreHits.action} />
                <View style={styles.grid}>
                  {genreHits.items.map((g) => (
                    <GenreTile
                      key={g.id}
                      name={g.name}
                      count={g.trackCount}
                      width={tileW}
                      onPress={() => router.push(`/genre/${g.id}`)}
                    />
                  ))}
                </View>
              </>
            )}
          </Animated.View>
        )}
      </ScrollView>
    </View>
  );
}

/** A song result; it follows the player itself so the screen doesn't re-render on play/pause. */
function SearchTrackRow({ track, onPress }: { track: TrackRow; onPress: () => void }) {
  const { colors } = useTheme();
  const active = usePlayer((s) => s.queue[s.index]?.id === track.id);
  const playing = usePlayer((s) => active && s.playing);
  // The same swipes as every other song list.
  return (
    <SwipeRow
      left={{
        icon: 'return-down-forward',
        color: colors.accent,
        onTrigger: () => void queueNext([track]),
      }}
      right={{
        icon: track.favorite ? 'heart-dislike' : 'heart',
        color: '#E5484D',
        onTrigger: () => void toggleFavorite([track.id], !track.favorite),
      }}
    >
      <TrackItem
        track={track}
        active={active}
        playing={playing}
        onPress={onPress}
        onLongPress={() => openTrackActions(track)}
        onMore={() => openTrackActions(track)}
      />
    </SwipeRow>
  );
}

/** "sad", "workout", "chill"?: a mix of your songs for that mood. */
function MoodBanner({ mood }: { mood: Mood }) {
  return (
    <PressableScale
      style={styles.mood}
      onPress={() => router.push(`/collection/${encodeURIComponent(`mood-${mood.id}`)}`)}
    >
      <LinearGradient
        colors={mood.colors}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={styles.moodInner}
      >
        <Ionicons name={mood.icon} size={26} color="#fff" />
        <View style={{ flex: 1 }}>
          <Txt variant="headline" tone="white">
            {mood.title}
          </Txt>
          <Txt variant="subhead" tone="white" style={{ opacity: 0.85 }}>
            Songs from your library for this mood
          </Txt>
        </View>
        <Pressable
          onPress={() => {
            Keyboard.dismiss();
            void playMood(mood);
          }}
          hitSlop={8}
          style={styles.moodPlay}
          accessibilityRole="button"
          accessibilityLabel={`Play ${mood.title}`}
        >
          <Ionicons name="play" size={18} color="#fff" style={{ marginLeft: 2 }} />
        </Pressable>
      </LinearGradient>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  mood: { marginHorizontal: layout.gutter, marginTop: space.md },
  moodInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: space.lg,
    borderRadius: radius.xl,
  },
  moodPlay: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: 'rgba(255,255,255,0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  box: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginHorizontal: layout.gutter,
    paddingHorizontal: space.md,
    height: 44,
    borderRadius: radius.lg,
  },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.md, paddingHorizontal: layout.gutter },
});
