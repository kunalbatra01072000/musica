import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { useEffect } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import Animated, { FadeInRight } from 'react-native-reanimated';

import { analysisAvailable } from '../ml/analyzer';
import { refreshAnalysisProgress, startAnalysis, useAnalysis } from '../ml/queue';
import { moodById } from '../mood/moods';
import { playMood } from '../mood/play';
import type { CollectionSummary } from '../playlists/collections';
import { useTheme } from '../theme/ThemeProvider';
import { layout, radius, space } from '../theme/tokens';
import { haptic, PressableScale, SectionHeader, Txt } from './primitives';

const CARD_W = 148;

/** Home's "How are you feeling?" row: one card per mood, tap to open, ▶ to play right away. */
export function MoodRow({ moods }: { moods: CollectionSummary[] }) {
  const { colors } = useTheme();
  const { done, total, auto, running } = useAnalysis();
  useEffect(() => {
    void refreshAnalysisProgress();
  }, []);
  const learning = analysisAvailable() && total > 0 && done < total;

  return (
    <>
      <SectionHeader title="How are you feeling?" />
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: layout.gutter, gap: space.md }}
      >
        {moods.map((c, i) => {
          const mood = moodById(c.key.slice('mood-'.length));
          return (
            <Animated.View
              key={c.key}
              entering={FadeInRight.delay(i * 50)
                .springify()
                .damping(18)}
            >
              <PressableScale
                onPress={() => router.push(`/collection/${encodeURIComponent(c.key)}`)}
                accessibilityLabel={`${c.title}, ${c.count} songs`}
              >
                <LinearGradient
                  colors={c.colors}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                  style={styles.card}
                >
                  <Ionicons name={c.icon as never} size={26} color="#fff" />
                  <View style={{ flex: 1 }} />
                  <Txt variant="headline" tone="white" numberOfLines={1}>
                    {c.title}
                  </Txt>
                  <Txt variant="caption" tone="white" numberOfLines={1} style={styles.sub}>
                    {c.subtitle} · {c.count}
                  </Txt>
                  {mood && (
                    <Pressable
                      onPress={() => {
                        haptic.impact();
                        void playMood(mood);
                      }}
                      hitSlop={8}
                      style={styles.play}
                      accessibilityRole="button"
                      accessibilityLabel={`Play ${c.title}`}
                    >
                      <Ionicons name="play" size={16} color="#fff" style={{ marginLeft: 2 }} />
                    </Pressable>
                  )}
                </LinearGradient>
              </PressableScale>
            </Animated.View>
          );
        })}
      </ScrollView>
      {learning && (
        <Pressable
          disabled={running || auto}
          onPress={() => startAnalysis(true)}
          style={[styles.note, { backgroundColor: colors.fill }]}
          accessibilityRole={running || auto ? undefined : 'button'}
        >
          <Ionicons name={running ? 'pulse' : 'sparkles'} size={16} color={colors.accent} />
          <Txt variant="subhead" tone="secondary" style={{ flex: 1 }}>
            {running || auto
              ? `Learning the mood of your songs · ${done} of ${total}`
              : 'Moods are guessed from genres. Tap to let musica listen to your songs for better picks.'}
          </Txt>
        </Pressable>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  card: { width: CARD_W, height: 128, borderRadius: radius.lg, padding: space.md },
  sub: { opacity: 0.85, letterSpacing: 0 },
  play: {
    position: 'absolute',
    right: space.md,
    top: space.md,
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(255,255,255,0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  note: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    marginHorizontal: layout.gutter,
    marginTop: space.md,
    padding: space.md,
    borderRadius: radius.md,
  },
});
