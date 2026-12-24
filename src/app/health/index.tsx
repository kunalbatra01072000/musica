import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

import { freeOrphans, fmtMb } from '@/health/actions';
import { deviceFiles } from '@/health/device';
import { type CheckKey, healthScore, summarize } from '@/health/health';
import { WITH_LYRICS, useQuery } from '@/hooks/useQuery';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space } from '@/theme/tokens';
import { Card, Divider, type IconName, plural, Skeleton, Txt } from '@/ui/primitives';
import { PageHeader, useBottomPad } from '@/ui/Screen';

interface Row {
  key: CheckKey;
  icon: IconName;
  color: string;
  title: string;
  detail: string;
  count: number;
  /** Optional extras (lyrics, genres) never count as problems. */
  optional?: boolean;
  onPress?: () => void;
}

export default function Health() {
  const { colors } = useTheme();
  const pad = useBottomPad();
  const { data: s, refresh } = useQuery((db) => summarize(db, deviceFiles), [], {
    on: WITH_LYRICS,
  });

  const score = s ? healthScore(s) : 0;
  const scoreColor = score >= 90 ? colors.success : score >= 70 ? '#F76B15' : colors.danger;

  const rows: Row[] = s
    ? [
        {
          key: 'duplicates',
          icon: 'copy',
          color: '#6B4EFF',
          title: 'Duplicates',
          count: s.duplicates,
          detail: s.duplicates
            ? `${plural(s.duplicates, 'song')} imported more than once`
            : 'No duplicate songs',
        },
        {
          key: 'artwork',
          icon: 'image',
          color: '#F76B15',
          title: 'Missing artwork',
          count: s.artwork,
          detail: s.artwork ? `${plural(s.artwork, 'album')} without a cover` : 'Every album has a cover',
        },
        {
          key: 'tags',
          icon: 'pricetags',
          color: '#3E63DD',
          title: 'Missing info',
          count: s.tags,
          detail: s.tags ? `${plural(s.tags, 'song')} with unknown artist or album` : 'All songs are tagged',
        },
        {
          key: 'files',
          icon: 'alert-circle',
          color: '#E5484D',
          title: 'Missing files',
          count: s.files,
          detail: s.files ? `${plural(s.files, 'song')} can’t be found on this phone` : 'All files present',
        },
        {
          key: 'orphans',
          icon: 'trash',
          color: '#8E4EC6',
          title: 'Unused files',
          count: s.orphans,
          detail: s.orphans ? `${fmtMb(s.orphanBytes)} you can free up` : 'No wasted space',
          onPress: () => void freeOrphans(refresh),
        },
        {
          key: 'lyrics',
          icon: 'document-text',
          color: '#D6409F',
          title: 'No lyrics',
          count: s.lyrics,
          optional: true,
          detail: s.lyrics ? plural(s.lyrics, 'song') : 'Every song has lyrics',
        },
        {
          key: 'genres',
          icon: 'musical-notes',
          color: '#12A594',
          title: 'No genre',
          count: s.genres,
          optional: true,
          detail: s.genres ? plural(s.genres, 'song') : 'Every song has a genre',
        },
      ]
    : [];
  const toFix = rows.filter((r) => !r.optional && r.count).length;
  const genreRow = rows.find((r) => r.key === 'genres');
  if (genreRow && genreRow.count) genreRow.onPress = () => router.push('/suggestions');

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: pad }} showsVerticalScrollIndicator={false}>
      <PageHeader
        title="Library health"
        subtitle={s ? `${plural(s.tracks, 'song')} checked` : 'Checking…'}
      />
      <View style={styles.body}>
        {!s ? (
          <>
            <Skeleton width="100%" height={96} rounded={radius.xl} />
            <Skeleton width="100%" height={360} rounded={radius.xl} />
          </>
        ) : (
          <Animated.View entering={FadeIn.duration(200)} style={{ gap: space.lg }}>
            <Card style={styles.scoreCard}>
              <View style={[styles.ring, { borderColor: scoreColor }]}>
                <Txt variant="title" style={{ color: scoreColor }}>
                  {score}
                </Txt>
              </View>
              <View style={{ flex: 1 }}>
                <Txt variant="headline">
                  {score >= 95 ? 'Looking great' : score >= 80 ? 'A little tidying' : 'Needs some love'}
                </Txt>
                <Txt variant="subhead" tone="secondary">
                  {toFix ? 'Tap an item to fix it' : 'Nothing to fix right now'}
                </Txt>
              </View>
            </Card>

            <Card>
              {rows.map((r, i) => (
                <View key={r.key}>
                  {i > 0 && <Divider inset={60} />}
                  <Pressable
                    disabled={!r.count}
                    onPress={r.onPress ?? (() => router.push(`/health/${r.key}`))}
                    style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.fill }]}
                    accessibilityRole="button"
                  >
                    <View style={[styles.icon, { backgroundColor: r.color }]}>
                      <Ionicons name={r.icon} size={16} color="#fff" />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Txt variant="callout" style={{ fontWeight: '600' }}>
                        {r.title}
                      </Txt>
                      <Txt variant="subhead" tone="secondary" numberOfLines={1}>
                        {r.detail}
                      </Txt>
                    </View>
                    {r.count ? (
                      <>
                        <View
                          style={[
                            styles.badge,
                            { backgroundColor: r.optional ? colors.fill : colors.accentSoft },
                          ]}
                        >
                          <Txt
                            variant="subhead"
                            tone={r.optional ? 'secondary' : 'accent'}
                            style={{ fontWeight: '700' }}
                          >
                            {r.count.toLocaleString()}
                          </Txt>
                        </View>
                        <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
                      </>
                    ) : (
                      <Ionicons name="checkmark-circle" size={22} color={colors.success} />
                    )}
                  </Pressable>
                </View>
              ))}
            </Card>
          </Animated.View>
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: layout.gutter, gap: space.lg },
  scoreCard: { flexDirection: 'row', alignItems: 'center', gap: space.lg, padding: space.lg },
  ring: {
    width: 64,
    height: 64,
    borderRadius: 32,
    borderWidth: 5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    minHeight: 62,
  },
  icon: { width: 30, height: 30, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  badge: {
    minWidth: 30,
    height: 24,
    borderRadius: 12,
    paddingHorizontal: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
