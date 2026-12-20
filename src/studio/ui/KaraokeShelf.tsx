import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native';

import { listStudioAssets } from '@/db/repos/studio';
import { useQuery } from '@/hooks/useQuery';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space } from '@/theme/tokens';
import { Artwork, PressableScale, SectionHeader, Txt } from '@/ui/primitives';

import { useStudio } from '../model';
import { usePrepare } from '../prepare';

/** Home: songs ready for karaoke (tap to sing), and the one getting ready, if any. */
export function KaraokeShelf({ tile }: { tile: number }) {
  const { colors } = useTheme();
  const enabled = useStudio((s) => s.enabled);
  const current = usePrepare((s) => s.current);
  const progress = usePrepare((s) => s.progress);
  const waiting = usePrepare((s) => s.queue.length);
  const { data: ready } = useQuery(
    (db) => (enabled ? listStudioAssets(db) : Promise.resolve([])),
    [enabled],
  );
  if (!enabled || (!ready?.length && !current && !waiting)) return null;

  return (
    <>
      <SectionHeader
        title="Ready to sing"
        action={{ label: 'All', onPress: () => router.push('/karaoke') }}
      />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: layout.gutter, gap: space.md }}
      >
        {(current || waiting > 0) && (
          <PressableScale style={{ width: tile, gap: 8 }} onPress={() => router.push('/karaoke')}>
            <View
              style={[styles.prep, { width: tile, height: tile, backgroundColor: colors.surface }]}
            >
              <ActivityIndicator color={colors.accent} />
              <Txt variant="subhead" tone="secondary" style={{ textAlign: 'center' }}>
                {current ? `${Math.round(progress * 100)}%` : 'Waiting'}
              </Txt>
            </View>
            <View>
              <Txt variant="callout" numberOfLines={1} style={{ fontWeight: '700' }}>
                Getting ready
              </Txt>
              <Txt variant="subhead" tone="secondary" numberOfLines={1}>
                {current?.title ?? `${waiting} waiting`}
              </Txt>
            </View>
          </PressableScale>
        )}
        {(ready ?? []).slice(0, 12).map((r) => (
          <PressableScale
            key={r.trackId}
            style={{ width: tile, gap: 8 }}
            onPress={() => router.push(`/sing/${r.trackId}`)}
            accessibilityLabel={`Sing ${r.title}`}
          >
            <View>
              <Artwork uri={r.artwork} size={tile} seed={r.title} rounded={radius.lg} />
              <View style={[styles.badge, { backgroundColor: colors.accent }]}>
                <Ionicons name="mic" size={16} color="#fff" />
              </View>
            </View>
            <View>
              <Txt variant="callout" numberOfLines={1} style={{ fontWeight: '700' }}>
                {r.title}
              </Txt>
              <Txt variant="subhead" tone="secondary" numberOfLines={1}>
                {r.artist ?? 'Unknown artist'}
              </Txt>
            </View>
          </PressableScale>
        ))}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  prep: { borderRadius: radius.lg, alignItems: 'center', justifyContent: 'center', gap: space.sm },
  badge: {
    position: 'absolute',
    right: 8,
    bottom: 8,
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
