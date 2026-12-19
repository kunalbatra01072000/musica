import { Ionicons } from '@expo/vector-icons';
import { type ReactNode, useEffect } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, {
  FadeIn,
  FadeOut,
  makeMutable,
  SlideInDown,
  SlideOutDown,
  useAnimatedStyle,
  useFrameCallback,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { create } from 'zustand';

import { openDb } from '../db/client';
import { type AlbumRow, getTracksByIds, listAlbums, type TrackRow } from '../db/repos/library';
import { rankAlbums } from '../lib/albumTargets';
import { useTheme } from '../theme/ThemeProvider';
import { motion, radius, space } from '../theme/tokens';
import { moveSongsToAlbum, openMoveToAlbum, promptNewAlbum } from './albumMove';
import { Artwork, Glass, haptic, plural, Txt } from './primitives';

/**
 * Long-press a song and drag it onto an album in the tray that slides up to move it there.
 * Long-press without moving keeps the old long-press behaviour (selection / actions).
 *
 * The finger stays owned by the row's pan gesture for the whole drag, so the overlay never takes
 * touches: hit-testing against the tray is plain arithmetic on the UI thread.
 */

const TILE = 84;
const GAP = 12;
const PAD = 20;
const TRAY_BODY = 168;
const MAX_ALBUMS = 40;
const LIFT_MS = 300;

type Target = { kind: 'new' } | { kind: 'album'; album: AlbumRow } | { kind: 'more' };

/** Idle → lifted (long-pressed) → dragging. */
const IDLE = 0;
const LIFTED = 1;
const DRAGGING = 2;

const drag = {
  phase: makeMutable(IDLE),
  x: makeMutable(0),
  y: makeMutable(0),
  ox: makeMutable(0),
  oy: makeMutable(0),
  hover: makeMutable(-1),
  scroll: makeMutable(0),
  maxScroll: makeMutable(0),
  trayTop: makeMutable(1e6),
  count: makeMutable(0),
};

interface DragState {
  /** A row is long-pressed: lists stop scrolling so the finger can drag. */
  lifted: boolean;
  tracks: TrackRow[] | null;
  targets: Target[];
  hover: number;
}

export const useAlbumDrag = create<DragState>(() => ({
  lifted: false,
  tracks: null,
  targets: [],
  hover: -1,
}));

function hitIndex(x: number, y: number): number {
  'worklet';
  const n = drag.count.get();
  if (!n || y < drag.trayTop.get()) return -1;
  const i = Math.floor((x - PAD + drag.scroll.get() + GAP / 2) / (TILE + GAP));
  return i >= 0 && i < n ? i : -1;
}

function onHover(i: number) {
  useAlbumDrag.setState({ hover: i });
  if (i >= 0) haptic.tap();
}

function updateHover() {
  'worklet';
  const i = hitIndex(drag.x.get(), drag.y.get());
  if (i !== drag.hover.get()) {
    drag.hover.set(i);
    scheduleOnRN(onHover, i);
  }
}

async function begin(ids: number[]) {
  const db = await openDb();
  const [tracks, albums] = await Promise.all([getTracksByIds(db, ids), listAlbums(db, 'title')]);
  if (drag.phase.get() !== DRAGGING || !tracks.length) return;
  const ranked = rankAlbums(albums, tracks);
  const targets: Target[] = [
    { kind: 'new' },
    ...ranked.slice(0, MAX_ALBUMS).map((album) => ({ kind: 'album' as const, album })),
    ...(ranked.length > MAX_ALBUMS ? [{ kind: 'more' as const }] : []),
  ];
  drag.scroll.set(0);
  drag.count.set(targets.length);
  useAlbumDrag.setState({ tracks, targets, hover: -1 });
}

function reset() {
  drag.phase.set(IDLE);
  drag.count.set(0);
  drag.hover.set(-1);
  useAlbumDrag.setState({ lifted: false, tracks: null, targets: [], hover: -1 });
}

function drop(index: number) {
  const { targets, tracks } = useAlbumDrag.getState();
  reset();
  const target = targets[index];
  if (!target || !tracks) return;
  const ids = tracks.map((t) => t.id);
  if (target.kind === 'album') void moveSongsToAlbum(ids, { albumId: target.album.id });
  else if (target.kind === 'new') promptNewAlbum(ids);
  else void openMoveToAlbum(ids);
}

/** Wraps a song row so it can be long-pressed and dragged onto an album. */
export function DragToAlbum({
  ids,
  onLongPress,
  enabled = true,
  children,
}: {
  /** Songs to move when this row is dragged (e.g. the whole selection). */
  ids: () => number[];
  /** Runs when the row is long-pressed and released without dragging. */
  onLongPress?: () => void;
  enabled?: boolean;
  children: ReactNode;
}) {
  const lift = () => {
    haptic.impact();
    useAlbumDrag.setState({ lifted: true });
  };
  const start = () => void begin(ids());
  const press = () => {
    reset();
    onLongPress?.();
  };
  const pan = usePanGesture({
    enabled,
    activateAfterLongPress: LIFT_MS,
    onActivate: (e) => {
      drag.phase.set(LIFTED);
      drag.ox.set(e.absoluteX);
      drag.oy.set(e.absoluteY);
      drag.x.set(e.absoluteX);
      drag.y.set(e.absoluteY);
      scheduleOnRN(lift);
    },
    onUpdate: (e) => {
      drag.x.set(e.absoluteX);
      drag.y.set(e.absoluteY);
      if (drag.phase.get() === LIFTED) {
        const dx = e.absoluteX - drag.ox.get();
        const dy = e.absoluteY - drag.oy.get();
        if (dx * dx + dy * dy > 100) {
          drag.phase.set(DRAGGING);
          scheduleOnRN(start);
        }
      }
      if (drag.phase.get() === DRAGGING) updateHover();
    },
    onDeactivate: (e) => {
      const phase = drag.phase.get();
      const hover = drag.hover.get();
      if (phase === LIFTED) scheduleOnRN(e.canceled ? reset : press);
      else if (phase === DRAGGING) scheduleOnRN(drop, e.canceled ? -1 : hover);
      drag.phase.set(IDLE);
    },
  });
  return <GestureDetector gesture={pan}>{children}</GestureDetector>;
}

/** Ghost card + album tray, rendered once above the navigator. */
export function AlbumDropLayer() {
  const tracks = useAlbumDrag((s) => s.tracks);
  if (!tracks) return null;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Animated.View
        entering={FadeIn.duration(motion.fast)}
        exiting={FadeOut.duration(motion.fast)}
        style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.28)' }]}
      />
      <Tray />
      <Ghost tracks={tracks} />
    </View>
  );
}

function Tray() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const targets = useAlbumDrag((s) => s.targets);
  const hover = useAlbumDrag((s) => s.hover);
  const trayHeight = TRAY_BODY + insets.bottom;

  useEffect(() => {
    drag.trayTop.set(height - trayHeight);
    const content = PAD * 2 + targets.length * TILE + Math.max(0, targets.length - 1) * GAP;
    drag.maxScroll.set(Math.max(0, content - width));
  }, [height, width, trayHeight, targets.length]);

  // Edge auto-scroll while the finger rests near the tray's sides.
  useFrameCallback((f) => {
    if (drag.phase.get() !== DRAGGING || drag.y.get() < drag.trayTop.get() - 60) return;
    const x = drag.x.get();
    const edge = 64;
    const v = x < edge ? -(edge - x) / edge : x > width - edge ? (x - (width - edge)) / edge : 0;
    if (!v) return;
    const dt = f.timeSincePreviousFrame ?? 16;
    const next = Math.min(drag.maxScroll.get(), Math.max(0, drag.scroll.get() + v * 0.9 * dt));
    if (next === drag.scroll.get()) return;
    drag.scroll.set(next);
    updateHover();
  });

  const rowStyle = useAnimatedStyle(() => ({ transform: [{ translateX: -drag.scroll.get() }] }));
  const t = targets[hover];
  const label = !t
    ? 'Drop on an album'
    : t.kind === 'album'
      ? t.album.title
      : t.kind === 'new'
        ? 'New album'
        : 'More albums…';

  return (
    <Animated.View
      entering={SlideInDown.springify().damping(22).stiffness(240)}
      exiting={SlideOutDown.duration(motion.fast)}
      style={[styles.tray, { height: trayHeight, paddingBottom: insets.bottom }]}
    >
      <Glass
        style={[StyleSheet.absoluteFill, styles.trayBg, { borderColor: colors.separator }]}
        intensity={90}
      />
      <Txt
        variant="subhead"
        tone={t ? 'accent' : 'secondary'}
        numberOfLines={1}
        style={styles.trayLabel}
      >
        {label}
      </Txt>
      <Animated.View style={[styles.tiles, rowStyle]}>
        {targets.map((target, i) => (
          <Tile
            key={target.kind === 'album' ? target.album.id : target.kind}
            target={target}
            index={i}
          />
        ))}
      </Animated.View>
    </Animated.View>
  );
}

function Tile({ target, index }: { target: Target; index: number }) {
  const { colors } = useTheme();
  const style = useAnimatedStyle(() => {
    const on = drag.hover.get() === index;
    return {
      transform: [{ scale: withSpring(on ? 1.12 : 1, motion.spring) }],
      opacity: withTiming(drag.hover.get() < 0 || on ? 1 : 0.6, { duration: 120 }),
    };
  });
  const ring = useAnimatedStyle(() => ({
    opacity: withTiming(drag.hover.get() === index ? 1 : 0, { duration: 120 }),
  }));
  const title =
    target.kind === 'album' ? target.album.title : target.kind === 'new' ? 'New album' : 'More…';
  return (
    <Animated.View style={[styles.tile, style]}>
      <View>
        {target.kind === 'album' ? (
          <Artwork uri={target.album.artwork} size={72} seed={target.album.title} icon="disc" />
        ) : (
          <View style={[styles.special, { backgroundColor: colors.accentSoft }]}>
            <Ionicons
              name={target.kind === 'new' ? 'add' : 'ellipsis-horizontal'}
              size={28}
              color={colors.accent}
            />
          </View>
        )}
        <Animated.View style={[styles.ring, { borderColor: colors.accent }, ring]} />
      </View>
      <Txt variant="caption" numberOfLines={1} style={styles.tileText}>
        {title}
      </Txt>
      {target.kind === 'album' && !!target.album.albumArtist && (
        <Txt variant="caption" tone="tertiary" numberOfLines={1} style={styles.tileSub}>
          {target.album.albumArtist}
        </Txt>
      )}
    </Animated.View>
  );
}

function Ghost({ tracks }: { tracks: TrackRow[] }) {
  const { colors } = useTheme();
  const first = tracks[0]!;
  const style = useAnimatedStyle(() => ({
    transform: [
      { translateX: drag.x.get() - 36 },
      { translateY: drag.y.get() - 92 },
      { scale: withSpring(drag.hover.get() >= 0 ? 0.86 : 1, motion.spring) },
      { rotate: '-2deg' },
    ],
  }));
  return (
    <Animated.View
      entering={FadeIn.duration(motion.fast)}
      style={[
        styles.ghost,
        { backgroundColor: colors.elevated, borderColor: colors.separator },
        style,
      ]}
    >
      <View>
        <Artwork uri={first.artwork} size={44} seed={first.album ?? first.title} />
        {tracks.length > 1 && (
          <View style={[styles.badge, { backgroundColor: colors.accent }]}>
            <Txt variant="caption" tone="onAccent" style={{ letterSpacing: 0 }}>
              {tracks.length}
            </Txt>
          </View>
        )}
      </View>
      <View style={{ maxWidth: 190 }}>
        <Txt variant="callout" numberOfLines={1} style={{ fontWeight: '600' }}>
          {tracks.length > 1 ? plural(tracks.length, 'song') : first.title}
        </Txt>
        <Txt variant="subhead" tone="secondary" numberOfLines={1}>
          {tracks.length > 1 ? first.title : (first.artist ?? first.album ?? '')}
        </Txt>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  tray: { position: 'absolute', left: 0, right: 0, bottom: 0, overflow: 'hidden' },
  trayBg: {
    borderTopLeftRadius: radius.xxl,
    borderTopRightRadius: radius.xxl,
    borderTopWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  trayLabel: {
    paddingHorizontal: PAD,
    paddingTop: space.lg,
    paddingBottom: space.md,
    fontWeight: '700',
  },
  tiles: { flexDirection: 'row', paddingHorizontal: PAD, gap: GAP },
  tile: { width: TILE, alignItems: 'center' },
  special: {
    width: 72,
    height: 72,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ring: {
    position: 'absolute',
    top: -4,
    left: -4,
    right: -4,
    bottom: -4,
    borderRadius: radius.md + 4,
    borderWidth: 3,
  },
  tileText: { marginTop: space.sm, letterSpacing: 0, textAlign: 'center', width: TILE },
  tileSub: { letterSpacing: 0, textAlign: 'center', width: TILE, fontWeight: '500' },
  ghost: {
    position: 'absolute',
    left: 0,
    top: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: space.sm,
    paddingRight: space.lg,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000',
    shadowOpacity: 0.3,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 10 },
    elevation: 16,
  },
  badge: {
    position: 'absolute',
    top: -6,
    right: -6,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
  },
});
