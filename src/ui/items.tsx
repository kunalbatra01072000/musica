import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { memo, type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, {
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { openDb } from '../db/client';
import { type AlbumRow, albumTracks, type TrackRow } from '../db/repos/library';
import { useTheme } from '../theme/ThemeProvider';
import { layout, motion, radius, space } from '../theme/tokens';
import { DragToQueue } from './albumDrag';
import {
  Artwork,
  fallbackGradient,
  fmtTime,
  haptic,
  type IconName,
  PlayingBars,
  PressableScale,
  Txt,
} from './primitives';

const SWIPE = 76;

export interface SwipeAction {
  icon: IconName;
  color: string;
  onTrigger: () => void;
}

/** Row with optional left/right swipe actions (spring back after triggering). */
export function SwipeRow({
  children,
  left,
  right,
  enabled = true,
}: {
  children: ReactNode;
  left?: SwipeAction;
  right?: SwipeAction;
  enabled?: boolean;
}) {
  const x = useSharedValue(0);
  const armed = useSharedValue(0);
  const hasLeft = !!left;
  const hasRight = !!right;
  const triggerLeft = () => left?.onTrigger();
  const triggerRight = () => right?.onTrigger();
  const buzz = () => haptic.impact();
  const pan = usePanGesture({
    enabled: enabled && (hasLeft || hasRight),
    activeOffsetX: [-14, 14],
    failOffsetY: [-10, 10],
    onUpdate: (e) => {
      let t = e.translationX;
      if (t > 0 && !hasLeft) t = 0;
      if (t < 0 && !hasRight) t = 0;
      x.value = t > 0 ? Math.min(t, SWIPE * 1.6) : Math.max(t, -SWIPE * 1.6);
      const isArmed = Math.abs(x.value) > SWIPE ? 1 : 0;
      if (isArmed !== armed.value) {
        armed.value = isArmed;
        if (isArmed) scheduleOnRN(buzz);
      }
    },
    onDeactivate: () => {
      if (x.value > SWIPE && hasLeft) scheduleOnRN(triggerLeft);
      else if (x.value < -SWIPE && hasRight) scheduleOnRN(triggerRight);
      armed.value = 0;
      x.value = withSpring(0, motion.spring);
    },
  });
  const rowStyle = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  // Backgrounds only show while swiping, so translucent press highlights stay neutral.
  const leftBgStyle = useAnimatedStyle(() => ({ opacity: x.get() > 0 ? 1 : 0 }));
  const rightBgStyle = useAnimatedStyle(() => ({ opacity: x.get() < 0 ? 1 : 0 }));
  const leftStyle = useAnimatedStyle(() => ({
    opacity: interpolate(x.value, [0, 30, SWIPE], [0, 0.6, 1], 'clamp'),
    transform: [{ scale: interpolate(x.value, [0, SWIPE], [0.6, 1], 'clamp') }],
  }));
  const rightStyle = useAnimatedStyle(() => ({
    opacity: interpolate(-x.value, [0, 30, SWIPE], [0, 0.6, 1], 'clamp'),
    transform: [{ scale: interpolate(-x.value, [0, SWIPE], [0.6, 1], 'clamp') }],
  }));
  return (
    <View>
      <View style={StyleSheet.absoluteFill}>
        {left && (
          <Animated.View
            style={[
              styles.swipeBg,
              { backgroundColor: left.color, justifyContent: 'flex-start' },
              leftBgStyle,
            ]}
          >
            <Animated.View style={leftStyle}>
              <Ionicons name={left.icon} size={22} color="#fff" />
            </Animated.View>
          </Animated.View>
        )}
        {right && (
          <Animated.View
            style={[
              styles.swipeBg,
              { backgroundColor: right.color, justifyContent: 'flex-end' },
              rightBgStyle,
            ]}
          >
            <Animated.View style={rightStyle}>
              <Ionicons name={right.icon} size={22} color="#fff" />
            </Animated.View>
          </Animated.View>
        )}
      </View>
      <GestureDetector gesture={pan}>
        <Animated.View style={rowStyle}>{children}</Animated.View>
      </GestureDetector>
    </View>
  );
}

export const TrackItem = memo(function TrackItem({
  track,
  active,
  playing,
  numbered,
  hideArtwork,
  selecting,
  selected,
  onPress,
  onLongPress,
  onMore,
  right,
}: {
  track: TrackRow;
  active?: boolean;
  playing?: boolean;
  numbered?: boolean;
  hideArtwork?: boolean;
  selecting?: boolean;
  selected?: boolean;
  onPress: () => void;
  onLongPress?: () => void;
  onMore?: () => void;
  right?: ReactNode;
}) {
  const { colors } = useTheme();
  const subtitle = numbered
    ? track.artist
    : [track.artist, track.album].filter(Boolean).join(' · ');
  const left =
    track.longForm && track.resumePosition && track.duration > 0
      ? Math.max(1, Math.round((track.duration - track.resumePosition) / 60))
      : 0;
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={320}
      style={({ pressed }) => [styles.row, { backgroundColor: pressed ? colors.fill : colors.bg }]}
      accessibilityRole="button"
      accessibilityLabel={`${track.title}, ${track.artist ?? ''}`}
      accessibilityState={{ selected }}
      // The ⋯ button sits inside this row, so screen readers reach it as a row action.
      accessibilityActions={
        onMore && !selecting ? [{ name: 'more', label: 'More options' }] : undefined
      }
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === 'more') onMore?.();
      }}
    >
      {selecting && (
        <Ionicons
          name={selected ? 'checkmark-circle' : 'ellipse-outline'}
          size={24}
          color={selected ? colors.accent : colors.textTertiary}
        />
      )}
      {numbered ? (
        <View style={styles.num}>
          {active ? (
            <PlayingBars active={!!playing} />
          ) : (
            <Txt variant="callout" tone="tertiary">
              {track.trackNo ?? '·'}
            </Txt>
          )}
        </View>
      ) : (
        !hideArtwork && (
          <View>
            <Artwork uri={track.artwork} size={48} seed={track.album ?? track.title} />
            {active && (
              <View style={[StyleSheet.absoluteFill, styles.activeOverlay]}>
                <PlayingBars active={!!playing} color="#fff" />
              </View>
            )}
          </View>
        )
      )}
      <View style={{ flex: 1, gap: 2 }}>
        <Txt
          variant="callout"
          tone={active ? 'accent' : 'primary'}
          numberOfLines={1}
          style={{ fontWeight: '600' }}
        >
          {track.title}
        </Txt>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
          {!!track.favorite && <Ionicons name="heart" size={11} color={colors.accent} />}
          <Txt variant="subhead" tone="secondary" numberOfLines={1} style={{ flexShrink: 1 }}>
            {[subtitle, left ? `${left} min left` : ''].filter(Boolean).join(' · ') ||
              fmtTime(track.duration)}
          </Txt>
        </View>
      </View>
      {right}
      {!selecting && onMore && (
        <Pressable onPress={onMore} hitSlop={12} accessibilityLabel="More" style={styles.more}>
          <Ionicons name="ellipsis-horizontal" size={18} color={colors.textSecondary} />
        </Pressable>
      )}
    </Pressable>
  );
});

/** Corner badge on albums and artists pinned to the top of the Library. */
export function PinBadge({ round = false }: { round?: boolean }) {
  const { colors } = useTheme();
  return (
    <View
      style={[
        styles.pin,
        { backgroundColor: colors.accent, borderColor: colors.bg },
        round ? { right: -4, top: -4 } : { right: 8, top: 8 },
      ]}
      accessibilityLabel="Pinned"
    >
      <Ionicons name="pin" size={14} color="#fff" style={{ transform: [{ rotate: '30deg' }] }} />
    </View>
  );
}

/** "Single" / "EP" for releases that aren't albums. */
export const releaseLabel = (type: AlbumRow['releaseType'] | undefined) =>
  type === 'single' ? 'Single' : type === 'ep' ? 'EP' : null;

export const AlbumTile = memo(function AlbumTile({
  album,
  width,
  onPress,
  onLongPress,
  draggable = false,
  showPin = false,
}: {
  album: Pick<AlbumRow, 'id' | 'title' | 'albumArtist' | 'artwork' | 'year'> &
    Partial<Pick<AlbumRow, 'releaseType' | 'pinnedAt'>>;
  width: number;
  /** Marks albums pinned to the top of the Library. */
  showPin?: boolean;
  onPress: () => void;
  onLongPress?: () => void;
  /** Long-press and drag onto the player to queue the album (its list must use useDragLock). */
  draggable?: boolean;
}) {
  const tile = (
    <PressableScale
      onPress={onPress}
      onLongPress={draggable ? undefined : onLongPress}
      style={{ width, gap: 6 }}
      accessibilityLabel={album.title}
      accessibilityHint={draggable ? 'Hold and drag onto the player to queue it' : undefined}
    >
      <View>
        <Artwork
          uri={album.artwork}
          size={width}
          seed={album.title}
          rounded={radius.lg}
          icon="disc"
        />
        {showPin && !!album.pinnedAt && <PinBadge />}
      </View>
      <View>
        <Txt variant="callout" numberOfLines={1} style={{ fontWeight: '600' }}>
          {album.title}
        </Txt>
        <Txt variant="subhead" tone="secondary" numberOfLines={1}>
          {releaseLabel(album.releaseType) ? `${releaseLabel(album.releaseType)} · ` : ''}
          {album.albumArtist ?? 'Unknown Artist'}
        </Txt>
      </View>
    </PressableScale>
  );
  if (!draggable) return tile;
  return (
    <DragToQueue
      onLongPress={onLongPress}
      source={() => ({
        title: album.title,
        subtitle: album.albumArtist,
        artwork: album.artwork,
        icon: 'disc',
        load: async () => albumTracks(await openDb(), album.id),
      })}
    >
      {tile}
    </DragToQueue>
  );
});

export function ListRow({
  title,
  subtitle,
  left,
  onPress,
  onLongPress,
  chevron = true,
}: {
  title: string;
  subtitle?: string;
  left?: ReactNode;
  onPress?: () => void;
  onLongPress?: () => void;
  chevron?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [
        styles.row,
        { backgroundColor: pressed ? colors.fill : 'transparent' },
      ]}
      accessibilityRole="button"
    >
      {left}
      <View style={{ flex: 1, gap: 2 }}>
        <Txt variant="callout" numberOfLines={1} style={{ fontWeight: '600' }}>
          {title}
        </Txt>
        {subtitle && (
          <Txt variant="subhead" tone="secondary" numberOfLines={1}>
            {subtitle}
          </Txt>
        )}
      </View>
      {chevron && <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />}
    </Pressable>
  );
}

export function GenreTile({
  name,
  count,
  width,
  onPress,
}: {
  name: string;
  count?: number;
  width: number;
  onPress: () => void;
}) {
  const [a, b] = fallbackGradient(name);
  return (
    <PressableScale
      onPress={onPress}
      style={{ width, height: width * 0.56, borderRadius: radius.lg, overflow: 'hidden' }}
      accessibilityLabel={name}
    >
      <LinearGradient
        colors={[a, b]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={styles.genreTile}
      >
        <Txt variant="headline" tone="white" numberOfLines={2}>
          {name}
        </Txt>
        {count !== undefined && (
          <Txt variant="subhead" tone="white" style={{ opacity: 0.8 }}>
            {count}
          </Txt>
        )}
      </LinearGradient>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  pin: {
    position: 'absolute',
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
  },
  genreTile: { flex: 1, padding: space.md, justifyContent: 'space-between' },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: layout.gutter,
    height: layout.rowHeight,
  },
  num: { width: 22, alignItems: 'center' },
  more: { padding: 4 },
  activeOverlay: {
    backgroundColor: 'rgba(0,0,0,0.45)',
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  swipeBg: { flex: 1, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 26 },
});
