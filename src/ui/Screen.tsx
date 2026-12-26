import { Ionicons } from '@expo/vector-icons';
import { FlashList } from '@shopify/flash-list';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useSegments } from 'expo-router';
import { type ReactNode, useState } from 'react';
import {
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import Animated, { FadeIn, useAnimatedStyle, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { TrackRow } from '../db/repos/library';
import { playTracks } from '../player/engine';
import { useCurrentTrack, usePlayer } from '../player/store';
import { shufflePlay } from '../radio/start';
import { useTheme } from '../theme/ThemeProvider';
import { layout, radius, space } from '../theme/tokens';
import { openTrackActions, queueNext, toggleFavorite } from './actions';
import { DragToAlbum, useAlbumDrag } from './albumDrag';
import { SwipeRow, TrackItem } from './items';
import {
  Button,
  EmptyState,
  Glass,
  IconButton,
  type IconName,
  RowSkeletons,
  Txt,
} from './primitives';

/** Bottom padding so content clears the tab bar, mini player and (on tabs) the voice mic. */
export function useBottomPad(): number {
  const insets = useSafeAreaInsets();
  const segments = useSegments();
  const hasQueue = usePlayer((s) => s.queue.length > 0);
  const inTabs = segments[0] === '(tabs)';
  const tabs = inTabs ? layout.tabBarHeight + layout.micSize + space.sm : 0;
  return insets.bottom + tabs + (hasQueue ? layout.miniPlayerHeight + space.lg : 0) + space.xl;
}

export function ScreenHeader({ title, right }: { title: string; right?: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.header, { paddingTop: insets.top + space.md }]}>
      <Txt variant="display" accessibilityRole="header" numberOfLines={1} style={{ flex: 1 }}>
        {title}
      </Txt>
      <View style={{ flexDirection: 'row', gap: space.xs }}>{right}</View>
    </View>
  );
}

/** Header for pushed (non-tab) screens: back button row, then a large title. */
export function PageHeader({
  title,
  subtitle,
  right,
}: {
  title: string;
  subtitle?: string;
  right?: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  return (
    <View style={{ paddingTop: insets.top + space.xs }}>
      <View style={styles.pageBar}>
        <IconButton name="chevron-back" label="Back" filled onPress={() => router.back()} />
        <View style={{ flexDirection: 'row', gap: space.xs }}>{right}</View>
      </View>
      <View style={{ paddingHorizontal: layout.gutter, paddingTop: space.sm, paddingBottom: space.md }}>
        <Txt variant="display" accessibilityRole="header" numberOfLines={1}>
          {title}
        </Txt>
        {subtitle && (
          <Txt variant="callout" tone="secondary" style={{ marginTop: 2 }}>
            {subtitle}
          </Txt>
        )}
      </View>
    </View>
  );
}

export function FloatingBar({
  title,
  visible,
  right,
}: {
  title: string;
  visible: boolean;
  right?: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const bg = useAnimatedStyle(() => ({ opacity: withTiming(visible ? 1 : 0, { duration: 180 }) }));
  return (
    <View style={[styles.floating, { paddingTop: insets.top }]} pointerEvents="box-none">
      <Animated.View style={[StyleSheet.absoluteFill, bg]} pointerEvents="none">
        <Glass style={StyleSheet.absoluteFill} />
        <View
          style={[
            StyleSheet.absoluteFill,
            { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.separator },
          ]}
        />
      </Animated.View>
      <View style={styles.floatingRow}>
        <IconButton
          name="chevron-back"
          label="Back"
          filled={!visible}
          onPress={() => router.back()}
        />
        <Animated.View style={[{ flex: 1, alignItems: 'center' }, bg]}>
          <Txt variant="headline" numberOfLines={1}>
            {title}
          </Txt>
        </Animated.View>
        <View style={{ minWidth: 40, flexDirection: 'row', justifyContent: 'flex-end' }}>
          {right}
        </View>
      </View>
    </View>
  );
}

export function PlayShuffle({ tracks, context }: { tracks: TrackRow[]; context: string }) {
  return (
    <View style={styles.playRow}>
      <Button
        title="Play"
        icon="play"
        style={{ flex: 1 }}
        disabled={!tracks.length}
        onPress={() => void playTracks(tracks, 0, { shuffle: false, context })}
      />
      <Button
        title="Shuffle"
        icon="shuffle"
        kind="secondary"
        style={{ flex: 1 }}
        disabled={!tracks.length}
        onPress={() => void shufflePlay(tracks, context)}
      />
    </View>
  );
}

/** Shared detail layout for albums, playlists, genres and special albums. */
export function CollectionScreen({
  title,
  subtitle,
  onSubtitlePress,
  meta,
  cover,
  tint,
  tracks,
  loading,
  numbered,
  hideArtwork,
  right,
  empty,
  entryActions,
  headerExtra,
}: {
  title: string;
  subtitle?: string | null;
  onSubtitlePress?: () => void;
  meta?: string;
  cover: ReactNode;
  tint?: string;
  tracks: TrackRow[];
  loading?: boolean;
  numbered?: boolean;
  hideArtwork?: boolean;
  right?: ReactNode;
  empty?: {
    icon: IconName;
    title: string;
    action?: { label: string; icon?: IconName; onPress: () => void };
  };
  entryActions?: (t: TrackRow, index: number) => void;
  headerExtra?: ReactNode;
}) {
  const { colors } = useTheme();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const pad = useBottomPad();
  const [scrolled, setScrolled] = useState(false);
  const lifted = useAlbumDrag((s) => s.lifted);
  const current = useCurrentTrack();
  const playing = usePlayer((s) => s.playing);
  const coverSize = Math.min(width * 0.62, 280);

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const s = e.nativeEvent.contentOffset.y > coverSize * 0.75;
    if (s !== scrolled) setScrolled(s);
  };

  const header = (
    <View>
      {tint && (
        <LinearGradient
          colors={[tint, colors.bg]}
          style={[StyleSheet.absoluteFill, { height: coverSize + insets.top + 120 }]}
        />
      )}
      <View style={[styles.hero, { paddingTop: insets.top + 56 }]}>
        <Animated.View entering={FadeIn.duration(260)} style={styles.coverShadow}>
          <View style={{ width: coverSize, height: coverSize }}>{cover}</View>
        </Animated.View>
        <Txt variant="title" style={styles.center} numberOfLines={2}>
          {title}
        </Txt>
        {subtitle && (
          <Txt
            variant="callout"
            tone="accent"
            style={styles.center}
            onPress={onSubtitlePress}
            numberOfLines={1}
          >
            {subtitle}
          </Txt>
        )}
        {meta && (
          <Txt variant="subhead" tone="secondary" style={styles.center}>
            {meta}
          </Txt>
        )}
        <PlayShuffle tracks={tracks} context={title} />
        {headerExtra}
      </View>
      {loading && <RowSkeletons count={6} />}
      {!loading && !tracks.length && empty && <EmptyState {...empty} />}
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <FlashList
        data={tracks}
        keyExtractor={(t, i) => `${t.id}-${i}`}
        scrollEnabled={!lifted}
        onScroll={onScroll}
        scrollEventThrottle={32}
        ListHeaderComponent={header}
        contentContainerStyle={{ paddingBottom: pad }}
        renderItem={({ item, index }) => (
          <SwipeRow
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
              ids={() => [item.id]}
              onLongPress={() =>
                entryActions ? entryActions(item, index) : openTrackActions(item)
              }
            >
              <TrackItem
                track={item}
                numbered={numbered}
                hideArtwork={hideArtwork}
                active={current?.id === item.id}
                playing={playing}
                onPress={() => void playTracks(tracks, index, { context: title })}
                onMore={() => (entryActions ? entryActions(item, index) : openTrackActions(item))}
              />
            </DragToAlbum>
          </SwipeRow>
        )}
      />
      <FloatingBar title={title} visible={scrolled} right={right} />
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: layout.gutter,
    paddingBottom: space.md,
  },
  pageBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.sm,
    height: 48,
  },
  floating: { position: 'absolute', top: 0, left: 0, right: 0 },
  floatingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.sm,
    height: 52,
  },
  hero: { alignItems: 'center', paddingHorizontal: layout.gutter, gap: 6, paddingBottom: space.lg },
  coverShadow: {
    marginBottom: space.md,
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 12 },
    elevation: 12,
    borderRadius: radius.xl,
  },
  center: { textAlign: 'center' },
  playRow: { flexDirection: 'row', gap: space.md, alignSelf: 'stretch', marginTop: space.md },
});

export { Ionicons };
