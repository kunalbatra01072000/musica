import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useLocalSearchParams } from 'expo-router';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  FadeIn,
  FadeInDown,
  FadeInUp,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
  ZoomIn,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';

import { WITH_PLAYS, useQuery } from '@/hooks/useQuery';
import { absUri } from '@/lib/paths';
import { getRecording } from '@/db/repos/studio';
import type { TrackRow } from '@/db/repos/library';
import { moodCondition } from '@/mood/moods';
import { playTracks } from '@/player/engine';
import { currentTrack, usePlayer } from '@/player/store';
import { recordingAsTrack } from '@/studio/recordings';
import {
  firstSong,
  fmtListening,
  karaokeStats,
  onRepeat,
  overview,
  periodRange,
  persona,
  rhythm,
  streaks,
  topAlbums,
  topArtists,
  topDecades,
  topGenres,
  topMoods,
  topTrackWhere,
  topTracks,
} from '@/stats/stats';
import { space } from '@/theme/tokens';
import { Artwork, Button, EmptyState, IconButton, plural, Txt } from '@/ui/primitives';

const STORY_MS = 6500;
const WEEKDAYS = Array.from({ length: 7 }, (_, d) =>
  new Date(2023, 0, 1 + d).toLocaleDateString(undefined, { weekday: 'long' }),
);

/** Animated number for the big stats (respects Reduce Motion). */
function useCountUp(target: number, ms = 1400): number {
  const reduced = useReducedMotion();
  const [v, setV] = useState(0);
  useEffect(() => {
    if (reduced) return;
    let raf = 0;
    const start = Date.now();
    const tick = () => {
      const k = Math.min(1, (Date.now() - start) / ms);
      setV(Math.round(target * (1 - Math.pow(1 - k, 3))));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, ms, reduced]);
  return reduced ? target : v;
}

function Big({ value, suffix }: { value: number; suffix: string }) {
  const n = useCountUp(value);
  return (
    <Animated.View entering={ZoomIn.springify().damping(14)} style={{ alignItems: 'center' }}>
      <Txt
        variant="display"
        tone="white"
        style={styles.huge}
        adjustsFontSizeToFit
        numberOfLines={1}
      >
        {n.toLocaleString()}
      </Txt>
      <Txt variant="title" tone="white" style={{ opacity: 0.9 }}>
        {suffix}
      </Txt>
    </Animated.View>
  );
}

function Line({
  children,
  delay = 0,
  size = 'title',
}: {
  children: ReactNode;
  delay?: number;
  size?: 'title' | 'headline' | 'callout';
}) {
  return (
    <Animated.View entering={FadeInDown.delay(delay).duration(500)}>
      <Txt
        variant={size}
        tone="white"
        style={{ textAlign: 'center', opacity: size === 'callout' ? 0.85 : 1 }}
      >
        {children}
      </Txt>
    </Animated.View>
  );
}

interface Story {
  key: string;
  colors: [string, string, string];
  render: () => ReactNode;
}

export default function Wrapped() {
  const { period = '' } = useLocalSearchParams<{ period: string }>();
  const range = useMemo(() => periodRange(period), [period]);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const reduced = useReducedMotion();

  const { data } = useQuery(
    async (db) => {
      if (!range) return null;
      const [o, tracks, artists, albums, genres, rh, st, moods, decades, repeat, first, karaoke] =
        await Promise.all([
          overview(db, range),
          topTracks(db, range, 25),
          topArtists(db, range, 5),
          topAlbums(db, range, 1),
          topGenres(db, range, 4),
          rhythm(db, range),
          streaks(db, Date.now(), range),
          topMoods(db, range),
          topDecades(db, range),
          onRepeat(db, range),
          firstSong(db, range),
          karaokeStats(db, range),
        ]);
      // A song for each story, played as you go through them when nothing else is playing.
      const pick = (where: string, params: (string | number)[] = []) =>
        topTrackWhere(db, range, where, params);
      const [artistSong, genreSong, moodSong, eraSong, albumSong, bestTake] = await Promise.all([
        artists[0]
          ? pick('t.id IN (SELECT track_id FROM track_artists WHERE artist_id = ?)', [
              artists[0].id,
            ])
          : null,
        genres[0]
          ? pick(
              `t.id IN (SELECT tg.track_id FROM track_genres tg JOIN genres gg ON gg.id = tg.genre_id
                WHERE gg.name = ?)`,
              [genres[0].name],
            )
          : null,
        moods[0] ? pick(moodCondition(moods[0].mood)) : null,
        decades[0]
          ? pick('t.year >= ? AND t.year < ?', [decades[0].decade, decades[0].decade + 10])
          : null,
        albums[0] ? pick('t.album_id = ?', [albums[0].id]) : null,
        karaoke.best ? getRecording(db, karaoke.best.id) : null,
      ]);
      const soundtrack: Record<string, TrackRow | null> = {
        intro: tracks[0] ?? null,
        minutes: tracks[0] ?? null,
        first,
        artist: artistSong,
        songs: tracks[0] ?? null,
        repeat,
        genre: genreSong,
        mood: moodSong,
        era: eraSong,
        album: albumSong,
        karaoke: bestTake?.mixPath ? recordingAsTrack(bestTake) : null,
      };
      return {
        o,
        tracks,
        artists,
        albums,
        genres,
        rh,
        st,
        moods,
        decades,
        repeat,
        first,
        karaoke,
        soundtrack,
      };
    },
    [period],
    { on: WITH_PLAYS },
  );

  const stories = useMemo<Story[]>(() => {
    if (!data || !range || (!data.o.plays && !data.karaoke.takes)) return [];
    const { o, tracks, artists, albums, genres, rh, st, moods, decades, repeat, first, karaoke } =
      data;
    const minutes = Math.round(o.seconds / 60);
    const p = persona(rh.hours);
    const busiest = rh.weekdays.indexOf(Math.max(...rh.weekdays));
    const out: Story[] = [
      {
        key: 'intro',
        colors: ['#1B1035', '#6B4EFF', '#E5484D'],
        render: () => (
          <>
            <Animated.View entering={ZoomIn.duration(600)}>
              <Ionicons name="sparkles" size={56} color="#fff" />
            </Animated.View>
            <Line delay={200} size="headline">
              Your
            </Line>
            <Animated.View entering={FadeInUp.delay(350).duration(600)}>
              <Txt
                variant="display"
                tone="white"
                style={[styles.huge, { fontSize: 60, lineHeight: 68 }]}
                numberOfLines={2}
                adjustsFontSizeToFit
              >
                {range.label}
              </Txt>
            </Animated.View>
            <Line delay={600} size="headline">
              in music
            </Line>
          </>
        ),
      },
      {
        key: 'minutes',
        colors: ['#0F2027', '#2C5364', '#12A594'],
        render: () => (
          <>
            <Line size="headline">You listened for</Line>
            <Big value={minutes} suffix="minutes" />
            <Line delay={700} size="callout">
              {minutes >= 1440
                ? `That's ${Math.round(minutes / 1440)} full day${minutes >= 2880 ? 's' : ''} of music`
                : `That's ${fmtListening(o.seconds)} of music`}
              {` across ${plural(o.days, 'day')}`}
            </Line>
          </>
        ),
      },
    ];
    if (!o.plays) out.pop();
    if (first)
      out.push({
        key: 'first',
        colors: ['#0B486B', '#3B8D99', '#F5AF19'],
        render: () => (
          <>
            <Line size="headline">Your {range.label} started with</Line>
            <Animated.View
              entering={ZoomIn.delay(150).springify().damping(13)}
              style={styles.shadow}
            >
              <Artwork
                uri={first.artwork}
                size={width * 0.5}
                seed={first.album ?? first.title}
                rounded={18}
              />
            </Animated.View>
            <Line delay={450}>{first.title}</Line>
            {first.artist && (
              <Line delay={600} size="callout">
                {first.artist}
              </Line>
            )}
          </>
        ),
      });
    const top = artists[0];
    if (top)
      out.push({
        key: 'artist',
        colors: ['#2A0845', '#6441A5', '#D6409F'],
        render: () => (
          <>
            <Line size="headline">Your top artist</Line>
            <Animated.View
              entering={ZoomIn.delay(150).springify().damping(13)}
              style={styles.shadow}
            >
              <Artwork
                uri={top.artwork}
                size={width * 0.55}
                seed={top.name}
                rounded={width * 0.275}
                icon="person"
              />
            </Animated.View>
            <Line delay={450}>{top.name}</Line>
            <Line delay={650} size="callout">
              {fmtListening(top.seconds)} together · {plural(top.plays, 'play')}
            </Line>
            {artists.length > 1 && (
              <Line delay={900} size="callout">
                Then{' '}
                {artists
                  .slice(1, 4)
                  .map((a) => a.name)
                  .join(', ')}
              </Line>
            )}
          </>
        ),
      });
    if (tracks.length)
      out.push({
        key: 'songs',
        colors: ['#1D2671', '#3E63DD', '#43CEA2'],
        render: () => (
          <>
            <Line size="headline">Your top songs</Line>
            <View style={{ alignSelf: 'stretch', gap: space.md, marginTop: space.md }}>
              {tracks.slice(0, 5).map((t, i) => (
                <Animated.View
                  key={t.id}
                  entering={FadeInDown.delay(200 + i * 140).duration(450)}
                  style={styles.songRow}
                >
                  <Txt variant="title" tone="white" style={{ width: 28, opacity: 0.8 }}>
                    {i + 1}
                  </Txt>
                  <Artwork uri={t.artwork} size={52} seed={t.album ?? t.title} />
                  <View style={{ flex: 1 }}>
                    <Txt variant="headline" tone="white" numberOfLines={1}>
                      {t.title}
                    </Txt>
                    <Txt variant="subhead" tone="white" numberOfLines={1} style={{ opacity: 0.75 }}>
                      {t.artist} · {plural(t.plays, 'play')}
                    </Txt>
                  </View>
                </Animated.View>
              ))}
            </View>
          </>
        ),
      });
    if (repeat)
      out.push({
        key: 'repeat',
        colors: ['#200122', '#6F0000', '#F76B15'],
        render: () => (
          <>
            <Line size="headline">On repeat</Line>
            <Animated.View
              entering={ZoomIn.delay(150).springify().damping(13)}
              style={styles.shadow}
            >
              <Artwork
                uri={repeat.artwork}
                size={width * 0.5}
                seed={repeat.album ?? repeat.title}
                rounded={18}
              />
            </Animated.View>
            <Line delay={450}>{repeat.title}</Line>
            <Line delay={650} size="callout">
              {plural(repeat.plays, 'play')} in a single day · {dayLabel(repeat.day)}
            </Line>
          </>
        ),
      });
    const g = genres[0];
    if (g)
      out.push({
        key: 'genre',
        colors: ['#3A1C71', '#D76D77', '#FFAF7B'],
        render: () => (
          <>
            <Line size="headline">Your sound was</Line>
            <Animated.View entering={ZoomIn.delay(150).springify().damping(12)}>
              <Txt
                variant="display"
                tone="white"
                style={[styles.huge, { fontSize: 52, lineHeight: 60 }]}
                numberOfLines={2}
                adjustsFontSizeToFit
              >
                {g.name}
              </Txt>
            </Animated.View>
            <Line delay={450} size="callout">
              {Math.round(g.share * 100)}% of everything you played
            </Line>
            {genres.length > 1 && (
              <Line delay={700} size="callout">
                with a side of{' '}
                {genres
                  .slice(1)
                  .map((x) => x.name)
                  .join(', ')}
              </Line>
            )}
          </>
        ),
      });
    const m = moods[0];
    if (m)
      out.push({
        key: 'mood',
        colors: ['#0B0B0F', m.mood.colors[1], m.mood.colors[0]],
        render: () => (
          <>
            <Animated.View entering={ZoomIn.springify().damping(12)}>
              <Ionicons name={m.mood.icon} size={80} color="#fff" />
            </Animated.View>
            <Line delay={200} size="headline">
              Your mood was mostly
            </Line>
            <Animated.View entering={FadeInUp.delay(350).duration(500)}>
              <Txt
                variant="display"
                tone="white"
                style={[styles.huge, { fontSize: 52, lineHeight: 60 }]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {m.mood.title}
              </Txt>
            </Animated.View>
            <Line delay={550} size="callout">
              {m.mood.subtitle} · {Math.round(m.share * 100)}% of your moods
            </Line>
            {moods.length > 1 && (
              <View style={{ alignSelf: 'stretch', gap: space.sm, marginTop: space.lg }}>
                {moods.slice(1, 4).map((x, i) => (
                  <Animated.View
                    key={x.mood.id}
                    entering={FadeInDown.delay(750 + i * 140).duration(400)}
                    style={styles.moodRow}
                  >
                    <Ionicons name={x.mood.icon} size={18} color="#fff" />
                    <Txt variant="headline" tone="white" style={{ flex: 1 }}>
                      {x.mood.title}
                    </Txt>
                    <Txt variant="headline" tone="white" style={{ opacity: 0.8 }}>
                      {Math.round(x.share * 100)}%
                    </Txt>
                  </Animated.View>
                ))}
              </View>
            )}
          </>
        ),
      });
    const era = decades[0];
    if (era)
      out.push({
        key: 'era',
        colors: ['#232526', '#414345', '#C79081'],
        render: () => (
          <>
            <Line size="headline">You lived in the</Line>
            <Animated.View entering={ZoomIn.delay(150).springify().damping(12)}>
              <Txt
                variant="display"
                tone="white"
                style={[styles.huge, { fontSize: 76, lineHeight: 84 }]}
              >
                {era.decade}s
              </Txt>
            </Animated.View>
            <Line delay={450} size="callout">
              {Math.round(era.share * 100)}% of your listening came from that decade
            </Line>
            {decades.length > 1 && (
              <Line delay={700} size="callout">
                then the{' '}
                {decades
                  .slice(1, 3)
                  .map((d) => `${d.decade}s`)
                  .join(' and the ')}
              </Line>
            )}
          </>
        ),
      });
    const al = albums[0];
    if (al)
      out.push({
        key: 'album',
        colors: ['#000000', '#434343', '#6B4EFF'],
        render: () => (
          <>
            <Line size="headline">Album on repeat</Line>
            <Animated.View
              entering={ZoomIn.delay(150).springify().damping(13)}
              style={styles.shadow}
            >
              <Artwork
                uri={al.artwork}
                size={width * 0.62}
                seed={al.title}
                rounded={18}
                icon="disc"
              />
            </Animated.View>
            <Line delay={450}>{al.title}</Line>
            <Line delay={600} size="callout">
              {[al.albumArtist, fmtListening(al.seconds)].filter(Boolean).join(' · ')}
            </Line>
          </>
        ),
      });
    if (p)
      out.push({
        key: 'persona',
        colors: ['#141E30', '#243B55', '#F76B15'],
        render: () => (
          <>
            <Animated.View entering={ZoomIn.springify().damping(12)}>
              <Ionicons name={p.icon} size={88} color="#fff" />
            </Animated.View>
            <Line delay={250} size="headline">
              {/^[aeiou]/i.test(p.title) ? "You're an" : "You're a"}
            </Line>
            <Animated.View entering={FadeInUp.delay(400).duration(500)}>
              <Txt
                variant="display"
                tone="white"
                style={[styles.huge, { fontSize: 44, lineHeight: 50 }]}
                numberOfLines={2}
                adjustsFontSizeToFit
              >
                {p.title}
              </Txt>
            </Animated.View>
            <Line delay={650} size="callout">
              {p.subtitle}
            </Line>
            {busiest >= 0 && rh.weekdays[busiest]! > 0 && (
              <Line delay={850} size="callout">
                Favourite day: {WEEKDAYS[busiest]}
              </Line>
            )}
          </>
        ),
      });
    if (karaoke.takes)
      out.push({
        key: 'karaoke',
        colors: ['#1F1C2C', '#B0124A', '#FFD54A'],
        render: () => (
          <>
            <Animated.View entering={ZoomIn.springify().damping(12)}>
              <Ionicons name="mic" size={72} color="#fff" />
            </Animated.View>
            <Line delay={150} size="headline">
              You took the mic
            </Line>
            <Big value={karaoke.takes} suffix={karaoke.takes === 1 ? 'time' : 'times'} />
            <Line delay={600} size="callout">
              {fmtListening(karaoke.seconds)} of singing across {plural(karaoke.songs, 'song')}
            </Line>
            {karaoke.best && (
              <Animated.View entering={FadeInDown.delay(850)} style={styles.streak}>
                <Ionicons name="star" size={20} color="#FFD54A" />
                <Txt variant="headline" tone="white" numberOfLines={1} style={{ flexShrink: 1 }}>
                  Best score {karaoke.best.score} · {karaoke.best.title}
                </Txt>
              </Animated.View>
            )}
            {karaoke.mostSung && (
              <Line delay={1050} size="callout">
                Your go-to: {karaoke.mostSung.title} ({plural(karaoke.mostSung.takes, 'take')})
              </Line>
            )}
          </>
        ),
      });
    if (o.newTracks || st.longest > 1)
      out.push({
        key: 'discover',
        colors: ['#134E5E', '#71B280', '#F7971E'],
        render: () => (
          <>
            {o.newTracks > 0 && (
              <>
                <Line size="headline">You discovered</Line>
                <Big value={o.newTracks} suffix={o.newTracks === 1 ? 'new song' : 'new songs'} />
                {o.newArtists > 0 && (
                  <Line delay={600} size="callout">
                    from {plural(o.newArtists, 'new artist')}
                  </Line>
                )}
              </>
            )}
            {st.longest > 1 && (
              <Animated.View entering={FadeInDown.delay(900)} style={styles.streak}>
                <Ionicons name="flame" size={22} color="#fff" />
                <Txt variant="headline" tone="white">
                  Longest streak: {plural(st.longest, 'day')}
                </Txt>
              </Animated.View>
            )}
          </>
        ),
      });
    out.push({
      key: 'outro',
      colors: ['#6B4EFF', '#9E8CFC', '#E5484D'],
      render: () => (
        <>
          <Line size="headline">That was your {range.label}</Line>
          <Animated.View entering={FadeIn.delay(200)} style={styles.summary}>
            <Summary label="Minutes" value={minutes.toLocaleString()} />
            <Summary label="Songs" value={o.tracks.toLocaleString()} />
            {top && <Summary label="Top artist" value={top.name} />}
            {tracks[0] && <Summary label="Top song" value={tracks[0].title} />}
            {g && <Summary label="Top genre" value={g.name} />}
            {m && <Summary label="Top mood" value={m.mood.title} />}
            <Summary label="Artists" value={o.artists.toLocaleString()} />
            {karaoke.takes > 0 && (
              <Summary label="Karaoke takes" value={karaoke.takes.toLocaleString()} />
            )}
          </Animated.View>
          {!!tracks.length && (
            <Button
              title="Play your top songs"
              icon="play"
              kind="secondary"
              style={{ backgroundColor: '#fff', alignSelf: 'stretch' }}
              onPress={() => {
                router.back();
                void playTracks(tracks, 0, { shuffle: false, context: `Top songs ${range.label}` });
              }}
            />
          )}
        </>
      ),
    });
    return out;
  }, [data, range, width]);

  const [index, setIndex] = useState(0);
  const progress = useSharedValue(0);
  const count = stories.length;

  const go = useCallback(
    (i: number) => {
      if (i >= count) {
        router.back();
        return;
      }
      setIndex(Math.max(0, i));
    },
    [count],
  );
  const advance = useCallback(() => go(index + 1), [go, index]);

  const run = useCallback(
    (from: number) => {
      // The last story stays until closed (it has buttons); Reduce Motion disables auto-advance.
      if (index >= count - 1 || reduced) {
        progress.set(1);
        return;
      }
      progress.set(from);
      progress.set(
        withTiming(1, { duration: (1 - from) * STORY_MS, easing: Easing.linear }, (done) => {
          if (done) scheduleOnRN(advance);
        }),
      );
    },
    [progress, index, count, advance, reduced],
  );

  useEffect(() => {
    if (count) run(0);
  }, [index, count, run]);

  // A soundtrack: when nothing was playing, each story plays its song (from its catchy middle),
  // with your top songs queued after. Pausing it turns the soundtrack off.
  const [soundtrack] = useState(() => !usePlayer.getState().playing);
  const soundtrackOff = useRef(false);
  const startedSoundtrack = useRef(false);
  useEffect(() => {
    if (!soundtrack || soundtrackOff.current || !data || !range || !count) return;
    const key = stories[Math.min(index, count - 1)]?.key;
    const song = key ? data.soundtrack[key] : null;
    if (!song) return;
    const player = usePlayer.getState();
    if (startedSoundtrack.current && !player.playing) {
      soundtrackOff.current = true;
      return;
    }
    if (currentTrack(player)?.id === song.id) return;
    startedSoundtrack.current = true;
    const highlight = song.id > 0 && song.duration > 60 ? Math.round(song.duration * 0.3) : 0;
    void playTracks([song, ...data.tracks.filter((t) => t.id !== song.id)], 0, {
      shuffle: false,
      context: `Wrapped · ${range.label}`,
      position: highlight,
    });
  }, [index, count, data, range, stories, soundtrack]);

  const bar = useAnimatedStyle(() => ({ width: `${progress.get() * 100}%` }));

  if (!range) return <EmptyState icon="sparkles" title="Not found" style={{ flex: 1 }} />;
  if (data !== undefined && !count)
    return (
      <View style={{ flex: 1, justifyContent: 'center' }}>
        <EmptyState
          icon="sparkles"
          title="Not enough listening yet"
          action={{ label: 'Close', onPress: () => router.back() }}
        />
      </View>
    );
  const story = stories[Math.min(index, count - 1)];
  if (!story) return <View style={{ flex: 1, backgroundColor: '#000' }} />;
  const blurArt =
    story.key === 'album'
      ? data?.albums[0]?.artwork
      : story.key === 'artist'
        ? data?.artists[0]?.artwork
        : null;

  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      <LinearGradient
        colors={story.colors}
        style={StyleSheet.absoluteFill}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
      />
      {blurArt && (
        <Image
          source={{ uri: absUri(blurArt) }}
          style={[StyleSheet.absoluteFill, { opacity: 0.35 }]}
          blurRadius={60}
          contentFit="cover"
        />
      )}
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={(e) => go(e.nativeEvent.locationX < width * 0.3 ? index - 1 : index + 1)}
        onLongPress={() => cancelAnimation(progress)}
        onPressOut={() => {
          if (progress.get() < 1 && index < count - 1) run(progress.get());
        }}
        delayLongPress={200}
        accessibilityRole="button"
        accessibilityLabel="Next story"
      />
      <View style={[styles.top, { paddingTop: insets.top + space.sm }]} pointerEvents="box-none">
        <View style={styles.bars} pointerEvents="none">
          {stories.map((s, i) => (
            <View key={s.key} style={styles.track}>
              {i < index && <View style={[styles.fill, { width: '100%' }]} />}
              {i === index && <Animated.View style={[styles.fill, bar]} />}
            </View>
          ))}
        </View>
        <View style={styles.topRow}>
          <Txt variant="caption" tone="white" style={{ opacity: 0.8 }}>
            MUSICA · {range.label.toUpperCase()}
          </Txt>
          <IconButton name="close" label="Close" color="#fff" onPress={() => router.back()} />
        </View>
      </View>
      <View
        key={story.key}
        style={[styles.content, { paddingBottom: insets.bottom + space.xxxl }]}
        pointerEvents="box-none"
      >
        {story.render()}
      </View>
    </View>
  );
}

/** "12 Mar" for "2026-03-12". */
function dayLabel(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y!, m! - 1, d!).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

function Summary({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.summaryItem}>
      <Txt variant="caption" tone="white" style={{ opacity: 0.75 }}>
        {label.toUpperCase()}
      </Txt>
      <Txt variant="headline" tone="white" numberOfLines={1}>
        {value}
      </Txt>
    </View>
  );
}

const styles = StyleSheet.create({
  top: { position: 'absolute', top: 0, left: 0, right: 0, paddingHorizontal: space.md, zIndex: 2 },
  bars: { flexDirection: 'row', gap: 4 },
  track: {
    flex: 1,
    height: 3,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.3)',
    overflow: 'hidden',
  },
  fill: { height: 3, backgroundColor: '#fff' },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: space.xs,
  },
  content: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: space.xxl,
    gap: space.md,
  },
  huge: { fontSize: 72, lineHeight: 80, textAlign: 'center', letterSpacing: -1.5 },
  shadow: {
    shadowColor: '#000',
    shadowOpacity: 0.4,
    shadowRadius: 30,
    shadowOffset: { width: 0, height: 16 },
    elevation: 16,
    marginVertical: space.md,
  },
  songRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  moodRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.lg,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(255,255,255,0.16)',
  },
  streak: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginTop: space.xl,
    paddingHorizontal: space.lg,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(255,255,255,0.18)',
  },
  summary: {
    alignSelf: 'stretch',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: space.md,
    marginVertical: space.lg,
    padding: space.lg,
    borderRadius: 20,
    backgroundColor: 'rgba(0,0,0,0.22)',
  },
  summaryItem: { width: '46%', gap: 2 },
});
