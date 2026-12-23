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

import { listGenres, search, type SearchResults } from '@/db/repos/library';
import { useQuery } from '@/hooks/useQuery';
import { type Mood, moodFromText, MOODS } from '@/mood/moods';
import { playMood } from '@/mood/play';
import { playTracks } from '@/player/engine';
import { useCurrentTrack, usePlayer } from '@/player/store';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space, type as typeScale } from '@/theme/tokens';
import { openAlbumActions, openTrackActions } from '@/ui/actions';
import { useDragLock } from '@/ui/albumDrag';
import { AlbumTile, GenreTile, ListRow, TrackItem } from '@/ui/items';
import {
  Artwork,
  Chip,
  EmptyState,
  plural,
  PressableScale,
  SectionHeader,
  Txt,
} from '@/ui/primitives';
import { ScreenHeader, useBottomPad } from '@/ui/Screen';

export default function Search() {
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const pad = useBottomPad();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const current = useCurrentTrack();
  const playing = usePlayer((s) => s.playing);
  const lifted = useDragLock();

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
                <SectionHeader title="Browse" />
                <View style={styles.grid}>
                  {genres.map((g) => (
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
                {results.tracks.slice(0, 8).map((t, i) => (
                  <TrackItem
                    key={t.id}
                    track={t}
                    active={current?.id === t.id}
                    playing={playing}
                    onPress={() => {
                      Keyboard.dismiss();
                      void playTracks(results.tracks, i, { context: `“${debounced.trim()}”` });
                    }}
                    onLongPress={() => openTrackActions(t)}
                    onMore={() => openTrackActions(t)}
                  />
                ))}
              </>
            )}
            {results.albums.length > 0 && (
              <>
                <SectionHeader title="Albums" />
                <ScrollView
                  horizontal
                  scrollEnabled={!lifted}
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ paddingHorizontal: layout.gutter, gap: space.md }}
                >
                  {results.albums.map((a) => (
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
                <SectionHeader title="Artists" />
                {results.artists.map((a) => (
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
                <SectionHeader title="Genres" />
                <View style={styles.grid}>
                  {results.genres.map((g) => (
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
