import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

import { WITH_PLAYS, useQuery } from '@/hooks/useQuery';
import { playTracks } from '@/player/engine';
import {
  activity,
  type Bucket,
  fmtListening,
  hasWrapped,
  karaokeStats,
  onRepeat,
  overview,
  periodRange,
  persona,
  rangeFor,
  type RangeKind,
  rhythm,
  streaks,
  topAlbums,
  topArtists,
  topDecades,
  topGenres,
  topMoods,
  topTracks,
} from '@/stats/stats';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space } from '@/theme/tokens';
import { BarChart, CHART_COLORS, Segmented, ShareBar } from '@/ui/charts';
import { AlbumTile, TrackItem } from '@/ui/items';
import {
  Artwork,
  Card,
  EmptyState,
  plural,
  PressableScale,
  SectionHeader,
  Skeleton,
  Txt,
} from '@/ui/primitives';
import { PageHeader, useBottomPad } from '@/ui/Screen';

const RANGES: { key: RangeKind; label: string }[] = [
  { key: 'week', label: 'Week' },
  { key: 'month', label: 'Month' },
  { key: 'year', label: 'Year' },
  { key: 'all', label: 'All time' },
];

const BUCKET: Record<RangeKind, Bucket> = {
  week: 'day',
  month: 'day',
  year: 'month',
  all: 'month',
};

function bucketLabel(key: string, bucket: Bucket, short = false): string {
  const [y, m, d] = key.split('-').map(Number);
  const date = new Date(y!, (m ?? 1) - 1, d ?? 1);
  if (bucket === 'year') return String(y);
  if (bucket === 'month')
    return date.toLocaleDateString(
      undefined,
      short ? { month: 'short' } : { month: 'long', year: 'numeric' },
    );
  return date.toLocaleDateString(
    undefined,
    short
      ? { day: 'numeric', month: 'short' }
      : { weekday: 'short', day: 'numeric', month: 'short' },
  );
}

const HOURS = Array.from({ length: 24 }, (_, h) =>
  new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' }),
);

export default function Stats() {
  const { colors } = useTheme();
  const pad = useBottomPad();
  const [kind, setKind] = useState<RangeKind>('month');
  const year = new Date().getFullYear();

  const { data } = useQuery(
    async (db) => {
      const r = rangeFor(kind);
      const [o, tracks, artists, albums, genres, act, rh, st, moods, decades, repeat, karaoke] =
        await Promise.all([
          overview(db, r),
          topTracks(db, r, 5),
          topArtists(db, r, 10),
          topAlbums(db, r, 10),
          topGenres(db, r, 6),
          activity(db, r, BUCKET[kind]),
          rhythm(db, r),
          streaks(db),
          topMoods(db, r),
          topDecades(db, r),
          onRepeat(db, r),
          karaokeStats(db, r),
        ]);
      const wrapped = (
        await Promise.all(
          [year, year - 1].map(async (y) =>
            (await hasWrapped(db, periodRange(String(y))!)) ? y : null,
          ),
        )
      ).filter((y): y is number => y !== null);
      return {
        o,
        tracks,
        artists,
        albums,
        genres,
        act,
        rh,
        st,
        moods,
        decades,
        repeat,
        karaoke,
        wrapped,
      };
    },
    [kind],
    { on: WITH_PLAYS },
  );

  const bucket = BUCKET[kind];
  const act = (data?.act ?? []).slice(kind === 'all' ? -36 : 0);
  const p = data ? persona(data.rh.hours) : null;
  const empty = data && data.o.plays === 0;

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: pad }} showsVerticalScrollIndicator={false}>
      <PageHeader title="Listening" />
      <View style={styles.body}>
        <Segmented options={RANGES} value={kind} onChange={setKind} />

        {!!data?.wrapped.length && (
          <View style={{ gap: space.sm }}>
            {data.wrapped.map((y) => (
              <PressableScale key={y} onPress={() => router.push(`/wrapped/${y}`)}>
                <LinearGradient
                  colors={y === year ? ['#6B4EFF', '#E5484D'] : ['#12A594', '#3E63DD']}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                  style={styles.wrapped}
                >
                  <Ionicons name="sparkles" size={22} color="#fff" />
                  <View style={{ flex: 1 }}>
                    <Txt variant="headline" tone="white">
                      {y === year ? `Your ${y} so far` : `Your ${y} Wrapped`}
                    </Txt>
                    <Txt variant="subhead" tone="white" style={{ opacity: 0.85 }}>
                      Your year in music, story by story
                    </Txt>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color="#fff" />
                </LinearGradient>
              </PressableScale>
            ))}
          </View>
        )}

        {!data && <Skeleton width="100%" height={150} rounded={radius.xl} />}

        {empty && (
          <EmptyState
            icon="stats-chart"
            title="Play some music to see your stats"
            style={{ marginTop: 40 }}
          />
        )}

        {data && !empty && (
          <Animated.View entering={FadeIn.duration(220)} style={{ gap: space.lg }} key={kind}>
            <LinearGradient
              colors={[colors.accent, '#9E8CFC']}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={styles.hero}
            >
              <Txt variant="caption" tone="white" style={{ opacity: 0.85 }}>
                YOU LISTENED FOR
              </Txt>
              <Txt variant="display" tone="white" style={{ fontSize: 40, lineHeight: 46 }}>
                {fmtListening(data.o.seconds)}
              </Txt>
              <View style={styles.pills}>
                <Pill icon="play" label={plural(data.o.plays, 'play')} />
                <Pill icon="musical-note" label={plural(data.o.tracks, 'song')} />
                <Pill icon="person" label={plural(data.o.artists, 'artist')} />
              </View>
            </LinearGradient>

            <Card style={styles.card}>
              <Txt variant="headline">Activity</Txt>
              <BarChart
                values={act.map((a) => a.seconds)}
                labels={act.map((a) => bucketLabel(a.key, bucket))}
                format={fmtListening}
                axis={
                  act.length
                    ? [
                        bucketLabel(act[0]!.key, bucket, true),
                        bucketLabel(act[Math.floor(act.length / 2)]!.key, bucket, true),
                        bucketLabel(act[act.length - 1]!.key, bucket, true),
                      ]
                    : undefined
                }
              />
            </Card>

            <View style={styles.row2}>
              <Card style={[styles.card, { flex: 1 }]}>
                <Ionicons name="flame" size={20} color="#F76B15" />
                <Txt variant="title">{plural(data.st.current, 'day')}</Txt>
                <Txt variant="subhead" tone="secondary">
                  Current streak
                </Txt>
              </Card>
              <Card style={[styles.card, { flex: 1 }]}>
                <Ionicons name="trophy" size={20} color="#FFB224" />
                <Txt variant="title">{plural(data.st.longest, 'day')}</Txt>
                <Txt variant="subhead" tone="secondary">
                  Best streak
                </Txt>
              </Card>
            </View>

            {data.o.newTracks > 0 && (
              <Card style={[styles.card, styles.inline]}>
                <Ionicons name="sparkles" size={20} color="#12A594" />
                <Txt variant="callout" style={{ flex: 1 }}>
                  {plural(data.o.newTracks, 'new song')} and{' '}
                  {plural(data.o.newArtists, 'new artist')} discovered
                </Txt>
              </Card>
            )}
          </Animated.View>
        )}
      </View>

      {data && !empty && (
        <>
          {!!data.artists.length && (
            <>
              <SectionHeader title="Top artists" />
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ paddingHorizontal: layout.gutter, gap: space.lg }}
              >
                {data.artists.map((a, i) => (
                  <PressableScale
                    key={a.id}
                    onPress={() => router.push(`/artist/${a.id}`)}
                    style={{ width: 96, alignItems: 'center', gap: 6 }}
                  >
                    <View>
                      <Artwork uri={a.artwork} size={88} seed={a.name} rounded={44} icon="person" />
                      <View style={[styles.rank, { backgroundColor: colors.text }]}>
                        <Txt variant="caption" style={{ color: colors.bg, letterSpacing: 0 }}>
                          {i + 1}
                        </Txt>
                      </View>
                    </View>
                    <Txt variant="subhead" numberOfLines={1} style={{ fontWeight: '600' }}>
                      {a.name}
                    </Txt>
                    <Txt variant="caption" tone="secondary" style={{ letterSpacing: 0 }}>
                      {fmtListening(a.seconds)}
                    </Txt>
                  </PressableScale>
                ))}
              </ScrollView>
            </>
          )}

          {!!data.tracks.length && (
            <>
              <SectionHeader title="Top songs" />
              {data.tracks.map((t, i) => (
                <TrackItem
                  key={t.id}
                  track={t}
                  onPress={() =>
                    void playTracks(data.tracks, i, { shuffle: false, context: 'Top songs' })
                  }
                  right={
                    <Txt variant="subhead" tone="secondary">
                      {plural(t.plays, 'play')}
                    </Txt>
                  }
                />
              ))}
            </>
          )}

          {!!data.albums.length && (
            <>
              <SectionHeader title="Top albums" />
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ paddingHorizontal: layout.gutter, gap: space.md }}
              >
                {data.albums.map((a) => (
                  <AlbumTile
                    key={a.id}
                    album={a}
                    width={130}
                    onPress={() => router.push(`/album/${a.id}`)}
                  />
                ))}
              </ScrollView>
            </>
          )}

          <View style={[styles.body, { marginTop: space.xxl }]}>
            {!!data.genres.length && (
              <Card style={styles.card}>
                <Txt variant="headline">Genres</Txt>
                <ShareBar
                  parts={data.genres.map((g, i) => ({
                    label: g.name,
                    share: g.share,
                    color: CHART_COLORS[i % CHART_COLORS.length]!,
                  }))}
                />
              </Card>
            )}

            {p && (
              <Card style={styles.card}>
                <View style={styles.inline}>
                  <Ionicons name={p.icon} size={22} color={colors.accent} />
                  <View style={{ flex: 1 }}>
                    <Txt variant="headline">{p.title}</Txt>
                    <Txt variant="subhead" tone="secondary">
                      {p.subtitle}
                    </Txt>
                  </View>
                </View>
                <BarChart
                  values={data.rh.hours}
                  labels={HOURS}
                  format={fmtListening}
                  height={64}
                  axis={[HOURS[0]!, HOURS[12]!, HOURS[23]!]}
                />
              </Card>
            )}

            {!!data.moods.length && (
              <Card style={styles.card}>
                <Txt variant="headline">Moods</Txt>
                <ShareBar
                  parts={data.moods.map((m) => ({
                    label: m.mood.title,
                    share: m.share,
                    color: m.mood.colors[0],
                  }))}
                />
              </Card>
            )}

            {!!data.decades.length && (
              <Card style={styles.card}>
                <Txt variant="headline">Eras</Txt>
                <ShareBar
                  parts={data.decades.slice(0, 5).map((d, i) => ({
                    label: `${d.decade}s`,
                    share: d.share,
                    color: CHART_COLORS[(i + 3) % CHART_COLORS.length]!,
                  }))}
                />
              </Card>
            )}

            {data.repeat && (
              <PressableScale
                onPress={() =>
                  void playTracks([data.repeat!], 0, { shuffle: false, context: 'On repeat' })
                }
              >
                <Card style={[styles.card, styles.inline]}>
                  <Artwork
                    uri={data.repeat.artwork}
                    size={56}
                    seed={data.repeat.album ?? data.repeat.title}
                    rounded={radius.md}
                  />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Txt variant="caption" tone="secondary" style={{ letterSpacing: 0.5 }}>
                      ON REPEAT
                    </Txt>
                    <Txt variant="headline" numberOfLines={1}>
                      {data.repeat.title}
                    </Txt>
                    <Txt variant="subhead" tone="secondary" numberOfLines={1}>
                      {plural(data.repeat.plays, 'play')} on {dayLabel(data.repeat.day)}
                    </Txt>
                  </View>
                  <Ionicons name="repeat" size={20} color={colors.accent} />
                </Card>
              </PressableScale>
            )}

            {(data.karaoke.takes > 0 || data.karaoke.prepared > 0) && (
              <PressableScale onPress={() => router.push('/recordings')}>
                <Card style={styles.card}>
                  <View style={styles.inline}>
                    <Ionicons name="mic" size={20} color="#E5484D" />
                    <Txt variant="headline" style={{ flex: 1 }}>
                      Karaoke
                    </Txt>
                    <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
                  </View>
                  <View style={styles.row2}>
                    <Figure
                      value={String(data.karaoke.takes)}
                      label={data.karaoke.takes === 1 ? 'take' : 'takes'}
                    />
                    <Figure value={fmtListening(data.karaoke.seconds)} label="sung" />
                    {data.karaoke.averageScore !== null && (
                      <Figure value={String(data.karaoke.averageScore)} label="avg score" />
                    )}
                  </View>
                  {data.karaoke.best && (
                    <Txt variant="subhead" tone="secondary" numberOfLines={1}>
                      Best take: {data.karaoke.best.title} · {data.karaoke.best.score}
                    </Txt>
                  )}
                  {data.karaoke.mostSung && (
                    <Txt variant="subhead" tone="secondary" numberOfLines={1}>
                      Sung most: {data.karaoke.mostSung.title} ·{' '}
                      {plural(data.karaoke.mostSung.takes, 'take')}
                    </Txt>
                  )}
                  {data.karaoke.prepared > 0 && (
                    <Txt variant="subhead" tone="secondary">
                      {plural(data.karaoke.prepared, 'song')} made ready to sing
                    </Txt>
                  )}
                </Card>
              </PressableScale>
            )}
          </View>
        </>
      )}
    </ScrollView>
  );
}

function Figure({ value, label }: { value: string; label: string }) {
  return (
    <View style={{ flex: 1 }}>
      <Txt variant="title" numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </Txt>
      <Txt variant="caption" tone="secondary" style={{ letterSpacing: 0 }}>
        {label}
      </Txt>
    </View>
  );
}

/** "12 Mar" for "2026-03-12". */
function dayLabel(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y!, m! - 1, d!).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

function Pill({ icon, label }: { icon: 'play' | 'musical-note' | 'person'; label: string }) {
  return (
    <View style={styles.pill}>
      <Ionicons name={icon} size={12} color="#fff" />
      <Txt variant="subhead" tone="white" style={{ fontWeight: '600' }}>
        {label}
      </Txt>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: layout.gutter, gap: space.lg },
  hero: { borderRadius: radius.xl, padding: space.xl, gap: 4 },
  pills: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.md },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    height: 28,
    borderRadius: 14,
    backgroundColor: 'rgba(255,255,255,0.2)',
  },
  card: { padding: space.lg, gap: space.sm },
  row2: { flexDirection: 'row', gap: space.md },
  inline: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  wrapped: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: space.lg,
    borderRadius: radius.xl,
  },
  rank: {
    position: 'absolute',
    right: 2,
    bottom: 2,
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
