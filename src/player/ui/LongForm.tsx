import { Ionicons } from '@expo/vector-icons';
import { useEffect, useRef } from 'react';
import { FlatList, Pressable, StyleSheet, View } from 'react-native';

import { chapterAt } from '../../tags/chapters';
import { space } from '../../theme/tokens';
import { fmtTime, PressableScale, Txt } from '../../ui/primitives';
import { showActions } from '../../ui/sheets';
import { fmtRate, nextSpeed, SPEEDS } from '../crossfade';
import { seek, setRate, skipBy } from '../engine';
import { usePlayer } from '../store';

const ROW_H = 56;

/** Circular arrow with the number of seconds inside (±15 / ±30). */
export function SkipButton({ seconds }: { seconds: number }) {
  const back = seconds < 0;
  return (
    <PressableScale
      onPress={() => void skipBy(seconds)}
      hapticOnPress
      scaleTo={0.88}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={back ? `Back ${-seconds} seconds` : `Forward ${seconds} seconds`}
      style={styles.skip}
    >
      <Ionicons
        name="reload"
        size={36}
        color="#fff"
        style={back ? { transform: [{ scaleX: -1 }] } : undefined}
      />
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        <View style={styles.skipLabel}>
          <Txt variant="caption" tone="white" style={{ fontSize: 10, letterSpacing: 0 }}>
            {Math.abs(seconds)}
          </Txt>
        </View>
      </View>
    </PressableScale>
  );
}

export function SpeedButton() {
  const rate = usePlayer((s) => s.rate);
  const pick = () =>
    showActions({
      title: 'Playback speed',
      subtitle: 'For audiobooks and other long tracks',
      actions: SPEEDS.map((r) => ({
        label: fmtRate(r),
        icon: 'speedometer-outline',
        selected: Math.abs(r - rate) < 0.01,
        onPress: () => setRate(r),
      })),
    });
  return (
    <Pressable
      onPress={() => setRate(nextSpeed(rate))}
      onLongPress={pick}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={`Speed ${fmtRate(rate)}. Long press for options`}
      style={[styles.speed, rate !== 1 && { backgroundColor: 'rgba(255,255,255,0.22)' }]}
    >
      <Txt variant="subhead" tone="white" style={{ fontWeight: '700' }}>
        {fmtRate(rate)}
      </Txt>
    </Pressable>
  );
}

/** Current chapter title (shown under the track title for long-form tracks). */
export function useCurrentChapter(): { index: number; title: string | null; count: number } {
  const chapters = usePlayer((s) => s.chapters);
  const index = usePlayer((s) => chapterAt(s.chapters, s.position));
  return { index, title: chapters[index]?.title ?? null, count: chapters.length };
}

export function ChaptersPanel() {
  const chapters = usePlayer((s) => s.chapters);
  const active = usePlayer((s) => chapterAt(s.chapters, s.position));
  const list = useRef<FlatList>(null);

  useEffect(() => {
    if (active >= 0) list.current?.scrollToIndex({ index: active, viewPosition: 0.3, animated: true });
  }, [active]);

  if (!chapters.length)
    return (
      <View style={styles.empty}>
        <Txt variant="headline" tone="white">
          No chapters
        </Txt>
      </View>
    );

  return (
    <FlatList
      ref={list}
      data={chapters}
      keyExtractor={(c, i) => `${i}-${c.start}`}
      getItemLayout={(_, index) => ({ length: ROW_H, offset: ROW_H * index, index })}
      contentContainerStyle={{ paddingHorizontal: space.xl, paddingBottom: space.xl }}
      showsVerticalScrollIndicator={false}
      renderItem={({ item, index }) => {
        const on = index === active;
        return (
          <Pressable
            onPress={() => void seek(item.start)}
            style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
          >
            <Txt variant="subhead" tone="white" style={{ width: 28, opacity: 0.5 }}>
              {index + 1}
            </Txt>
            <Txt
              variant="callout"
              tone="white"
              numberOfLines={1}
              style={{ flex: 1, fontWeight: on ? '700' : '500', opacity: on ? 1 : 0.75 }}
            >
              {item.title}
            </Txt>
            <Txt variant="subhead" tone="white" style={{ opacity: 0.55 }}>
              {fmtTime(item.start)}
            </Txt>
          </Pressable>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  skip: { width: 52, height: 52, alignItems: 'center', justifyContent: 'center' },
  skipLabel: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingTop: 2 },
  speed: {
    minWidth: 52,
    height: 32,
    paddingHorizontal: 10,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  row: { height: ROW_H, flexDirection: 'row', alignItems: 'center', gap: space.sm },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
