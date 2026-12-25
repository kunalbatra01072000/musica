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
  type SharedValue,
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
import { listPlaylists, type PlaylistSummary } from '../db/repos/playlists';
import { rankAlbums } from '../lib/albumTargets';
import { playTracks } from '../player/engine';
import { usePlayer } from '../player/store';
import { toast } from '../store/toast';
import { useTheme } from '../theme/ThemeProvider';
import { layout, motion, radius, space } from '../theme/tokens';
import {
  addSongsToPlaylist,
  addTracksToPlaylist,
  newPlaylistWith,
  queueLast,
  queueNext,
} from './actions';
import {
  moveSongsToAlbum,
  openMoveToAlbum,
  promptNewAlbum,
  releaseSongsAsSingles,
} from './albumMove';
import { Artwork, Glass, haptic, type IconName, Mosaic, plural, Txt } from './primitives';

/**
 * Drag and drop, all driven by one long-press-then-drag gesture on the item:
 * - songs onto an album or a playlist, in a tray that slides up (DragToAlbum);
 * - albums and playlists onto the player at the bottom, to play next / add to the queue
 *   (DragToQueue).
 * Long-press without moving keeps the old long-press behaviour (selection / actions).
 *
 * The finger stays owned by the item's pan gesture for the whole drag, so the overlay never takes
 * touches: hit-testing the drop targets is plain arithmetic on the UI thread.
 */

const TILE = 84;
const GAP = 12;
const PAD = 20;
const LABEL_H = 46;
const ROW_H = 120;
const TRAY_BODY = LABEL_H + ROW_H * 2 + 6;
const MAX_TARGETS = 40;
const LIFT_MS = 300;
/** Hover codes: row * ROW_CODE + index. */
const ROW_CODE = 1000;

type Target =
  | { kind: 'new-album' }
  | { kind: 'single' }
  | { kind: 'album'; album: AlbumRow }
  | { kind: 'more-albums' }
  | { kind: 'new-playlist' }
  | { kind: 'playlist'; playlist: PlaylistSummary }
  | { kind: 'more-playlists' };

/** What's being dragged to the player. */
export interface QueueSource {
  title: string;
  subtitle?: string | null;
  artwork?: string | null;
  covers?: string[];
  icon?: IconName;
  load: () => Promise<TrackRow[]>;
}

/** Idle → lifted (long-pressed) → dragging. */
const IDLE = 0;
const LIFTED = 1;
const DRAGGING = 2;

/** Songs → albums / playlists, or an album / playlist → the player. */
const SONGS = 0;
const QUEUE = 1;

const drag = {
  phase: makeMutable(IDLE),
  mode: makeMutable(SONGS),
  x: makeMutable(0),
  y: makeMutable(0),
  ox: makeMutable(0),
  oy: makeMutable(0),
  hover: makeMutable(-1),
  scroll: [makeMutable(0), makeMutable(0)] as SharedValue<number>[],
  maxScroll: [makeMutable(0), makeMutable(0)] as SharedValue<number>[],
  count: [makeMutable(0), makeMutable(0)] as SharedValue<number>[],
  trayTop: makeMutable(1e6),
  /** Player drop zones: top / bottom edge, and 1 (Play) or 2 (Play next | Add to queue). */
  zoneTop: makeMutable(1e6),
  zoneBottom: makeMutable(1e6),
  zones: makeMutable(2),
  width: makeMutable(400),
};

interface DragState {
  /** An item is long-pressed: lists stop scrolling so the finger can drag. */
  lifted: boolean;
  tracks: TrackRow[] | null;
  rows: [Target[], Target[]];
  queue: QueueSource | null;
  /** 1: Drop to play (nothing playing), 2: Play next | Add to queue. */
  zones: number;
  hover: number;
}

export const useAlbumDrag = create<DragState>(() => ({
  lifted: false,
  tracks: null,
  rows: [[], []],
  queue: null,
  zones: 2,
  hover: -1,
}));

/** Lists hosting draggable items stop scrolling while one is held. */
export const useDragLock = () => useAlbumDrag((s) => s.lifted);

function hitCode(x: number, y: number): number {
  'worklet';
  if (drag.mode.get() === QUEUE) {
    if (y < drag.zoneTop.get() - 48 || y > drag.zoneBottom.get() + 36) return -1;
    return drag.zones.get() === 1 || x < drag.width.get() / 2 ? 0 : 1;
  }
  const top = drag.trayTop.get() + LABEL_H;
  if (y < top) return -1;
  const row = y < top + ROW_H ? 0 : 1;
  const n = drag.count[row]!.get();
  const i = Math.floor((x - PAD + drag.scroll[row]!.get() + GAP / 2) / (TILE + GAP));
  return n && i >= 0 && i < n ? row * ROW_CODE + i : -1;
}

function onHover(code: number) {
  useAlbumDrag.setState({ hover: code });
  if (code >= 0) haptic.tap();
}

function updateHover() {
  'worklet';
  const code = hitCode(drag.x.get(), drag.y.get());
  if (code !== drag.hover.get()) {
    drag.hover.set(code);
    scheduleOnRN(onHover, code);
  }
}

async function beginSongs(ids: number[]) {
  const db = await openDb();
  const [tracks, albums, playlists] = await Promise.all([
    getTracksByIds(db, ids),
    listAlbums(db, 'title'),
    listPlaylists(db),
  ]);
  if (drag.phase.get() !== DRAGGING || !tracks.length) return;
  const ranked = rankAlbums(albums, tracks);
  const manual = playlists.filter((p) => p.type === 'manual');
  const rows: [Target[], Target[]] = [
    [
      { kind: 'new-album' },
      { kind: 'single' },
      ...ranked.slice(0, MAX_TARGETS).map((album) => ({ kind: 'album' as const, album })),
      ...(ranked.length > MAX_TARGETS ? [{ kind: 'more-albums' as const }] : []),
    ],
    [
      { kind: 'new-playlist' },
      ...manual.slice(0, MAX_TARGETS).map((playlist) => ({ kind: 'playlist' as const, playlist })),
      ...(manual.length > MAX_TARGETS ? [{ kind: 'more-playlists' as const }] : []),
    ],
  ];
  rows.forEach((r, i) => {
    drag.scroll[i]!.set(0);
    drag.count[i]!.set(r.length);
  });
  useAlbumDrag.setState({ tracks, rows, hover: -1 });
}

function beginQueue(source: QueueSource) {
  if (drag.phase.get() !== DRAGGING) return;
  const zones = usePlayer.getState().queue.length ? 2 : 1;
  drag.zones.set(zones);
  useAlbumDrag.setState({ queue: source, zones, hover: -1 });
}

function reset() {
  drag.phase.set(IDLE);
  drag.count[0]!.set(0);
  drag.count[1]!.set(0);
  drag.hover.set(-1);
  useAlbumDrag.setState({ lifted: false, tracks: null, rows: [[], []], queue: null, hover: -1 });
}

function dropSongs(code: number) {
  const { rows, tracks } = useAlbumDrag.getState();
  reset();
  const target = code >= 0 ? rows[Math.floor(code / ROW_CODE)]?.[code % ROW_CODE] : undefined;
  if (!target || !tracks) return;
  const ids = tracks.map((t) => t.id);
  switch (target.kind) {
    case 'album':
      return void moveSongsToAlbum(ids, { albumId: target.album.id });
    case 'new-album':
      return promptNewAlbum(ids);
    case 'single':
      return void releaseSongsAsSingles(ids);
    case 'more-albums':
      return void openMoveToAlbum(ids);
    case 'playlist':
      haptic.success();
      return void addSongsToPlaylist(target.playlist.id, target.playlist.name, ids);
    case 'new-playlist':
      return newPlaylistWith(ids);
    case 'more-playlists':
      return void addTracksToPlaylist(ids);
  }
}

async function dropQueue(code: number) {
  const { queue } = useAlbumDrag.getState();
  const zones = drag.zones.get();
  reset();
  if (!queue || code < 0) return;
  const tracks = await queue.load();
  if (!tracks.length) {
    toast('Nothing to play here', 'alert-circle');
    return;
  }
  haptic.success();
  if (zones === 1) await playTracks(tracks, 0, { context: queue.title });
  else if (code === 0) await queueNext(tracks);
  else await queueLast(tracks);
}

/** Long-press → lift → drag, shared by both kinds of drag. */
function useLiftDrag({
  mode,
  enabled,
  onStart,
  onDrop,
  onLongPress,
}: {
  mode: number;
  enabled: boolean;
  onStart: () => void;
  onDrop: (code: number) => void;
  onLongPress?: () => void;
}) {
  const lift = () => {
    haptic.impact();
    useAlbumDrag.setState({ lifted: true });
  };
  const press = () => {
    reset();
    onLongPress?.();
  };
  return usePanGesture({
    enabled,
    activateAfterLongPress: LIFT_MS,
    onActivate: (e) => {
      drag.phase.set(LIFTED);
      drag.mode.set(mode);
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
          scheduleOnRN(onStart);
        }
      }
      if (drag.phase.get() === DRAGGING) updateHover();
    },
    onDeactivate: (e) => {
      const phase = drag.phase.get();
      const hover = drag.hover.get();
      if (phase === LIFTED) scheduleOnRN(e.canceled ? reset : press);
      else if (phase === DRAGGING) scheduleOnRN(onDrop, e.canceled ? -1 : hover);
      drag.phase.set(IDLE);
    },
  });
}

/** Wraps a song row so it can be long-pressed and dragged onto an album or a playlist. */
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
  const pan = useLiftDrag({
    mode: SONGS,
    enabled,
    onStart: () => void beginSongs(ids()),
    onDrop: dropSongs,
    onLongPress,
  });
  return <GestureDetector gesture={pan}>{children}</GestureDetector>;
}

/** Wraps an album or playlist so it can be dragged onto the player to queue its songs. */
export function DragToQueue({
  source,
  onLongPress,
  enabled = true,
  children,
}: {
  source: () => QueueSource;
  onLongPress?: () => void;
  enabled?: boolean;
  children: ReactNode;
}) {
  const pan = useLiftDrag({
    mode: QUEUE,
    enabled,
    onStart: () => beginQueue(source()),
    onDrop: (code) => void dropQueue(code),
    onLongPress,
  });
  return <GestureDetector gesture={pan}>{children}</GestureDetector>;
}

/**
 * The drag overlays, rendered once above the navigator. `playerBottom` is the mini player's
 * distance from the bottom of the screen (where albums and playlists are dropped).
 */
export function AlbumDropLayer({ playerBottom }: { playerBottom: number }) {
  const tracks = useAlbumDrag((s) => s.tracks);
  const queue = useAlbumDrag((s) => s.queue);
  if (!tracks && !queue) return null;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Animated.View
        entering={FadeIn.duration(motion.fast)}
        exiting={FadeOut.duration(motion.fast)}
        style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.32)' }]}
      />
      {tracks && (
        <>
          <Tray />
          <Ghost
            artwork={tracks[0]!.artwork}
            seed={tracks[0]!.album ?? tracks[0]!.title}
            count={tracks.length}
            title={tracks.length > 1 ? plural(tracks.length, 'song') : tracks[0]!.title}
            subtitle={
              tracks.length > 1 ? tracks[0]!.title : (tracks[0]!.artist ?? tracks[0]!.album ?? '')
            }
          />
        </>
      )}
      {queue && (
        <>
          <QueueZones bottom={playerBottom} />
          <Ghost
            artwork={queue.artwork}
            covers={queue.covers}
            icon={queue.icon}
            seed={queue.title}
            title={queue.title}
            subtitle={queue.subtitle ?? ''}
          />
        </>
      )}
    </View>
  );
}

function Tray() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const rows = useAlbumDrag((s) => s.rows);
  const hover = useAlbumDrag((s) => s.hover);
  const trayHeight = TRAY_BODY + insets.bottom;

  useEffect(() => {
    drag.trayTop.set(height - trayHeight);
    rows.forEach((r, i) => {
      const content = PAD * 2 + r.length * TILE + Math.max(0, r.length - 1) * GAP;
      drag.maxScroll[i]!.set(Math.max(0, content - width));
    });
  }, [height, width, trayHeight, rows]);

  // Edge auto-scroll of the row under the finger while it rests near the tray's sides.
  useFrameCallback((f) => {
    if (drag.phase.get() !== DRAGGING || drag.mode.get() !== SONGS) return;
    const top = drag.trayTop.get() + LABEL_H;
    const y = drag.y.get();
    if (y < top - 30) return;
    const row = y < top + ROW_H ? 0 : 1;
    const x = drag.x.get();
    const edge = 64;
    const v = x < edge ? -(edge - x) / edge : x > width - edge ? (x - (width - edge)) / edge : 0;
    if (!v) return;
    const scroll = drag.scroll[row]!;
    const dt = f.timeSincePreviousFrame ?? 16;
    const next = Math.min(drag.maxScroll[row]!.get(), Math.max(0, scroll.get() + v * 0.9 * dt));
    if (next === scroll.get()) return;
    scroll.set(next);
    updateHover();
  });

  const t = hover >= 0 ? rows[Math.floor(hover / ROW_CODE)]?.[hover % ROW_CODE] : undefined;
  const label = !t ? 'Drop on an album or a playlist' : targetTitle(t, true);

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
      {rows.map((row, r) => (
        <TileRow key={r} row={r} targets={row} />
      ))}
    </Animated.View>
  );
}

function TileRow({ row, targets }: { row: number; targets: Target[] }) {
  const style = useAnimatedStyle(() => ({
    transform: [{ translateX: -drag.scroll[row]!.get() }],
  }));
  return (
    <View style={styles.row}>
      <Animated.View style={[styles.tiles, style]}>
        {targets.map((target, i) => (
          <Tile key={targetKey(target)} target={target} code={row * ROW_CODE + i} />
        ))}
      </Animated.View>
    </View>
  );
}

const targetKey = (t: Target) =>
  t.kind === 'album' ? `a${t.album.id}` : t.kind === 'playlist' ? `p${t.playlist.id}` : t.kind;

function targetTitle(t: Target, long = false): string {
  switch (t.kind) {
    case 'album':
      return long ? `Move to ${t.album.title}` : t.album.title;
    case 'playlist':
      return long ? `Add to ${t.playlist.name}` : t.playlist.name;
    case 'new-album':
      return 'New album';
    case 'single':
      return long ? 'Release as single' : 'Single';
    case 'new-playlist':
      return 'New playlist';
    case 'more-albums':
      return long ? 'More albums…' : 'More…';
    case 'more-playlists':
      return long ? 'More playlists…' : 'More…';
  }
}

function Tile({ target, code }: { target: Target; code: number }) {
  const { colors } = useTheme();
  const style = useAnimatedStyle(() => {
    const on = drag.hover.get() === code;
    return {
      transform: [{ scale: withSpring(on ? 1.12 : 1, motion.spring) }],
      opacity: withTiming(drag.hover.get() < 0 || on ? 1 : 0.6, { duration: 120 }),
    };
  });
  const ring = useAnimatedStyle(() => ({
    opacity: withTiming(drag.hover.get() === code ? 1 : 0, { duration: 120 }),
  }));
  const special =
    target.kind === 'new-album' || target.kind === 'new-playlist'
      ? 'add'
      : target.kind === 'single'
        ? 'musical-note'
        : target.kind === 'more-albums' || target.kind === 'more-playlists'
          ? 'ellipsis-horizontal'
          : null;
  const sub =
    target.kind === 'album'
      ? target.album.albumArtist
      : target.kind === 'playlist'
        ? plural(target.playlist.trackCount, 'song')
        : target.kind === 'single'
          ? 'No album'
          : target.kind === 'new-album' || target.kind === 'more-albums'
            ? 'Album'
            : 'Playlist';
  return (
    <Animated.View style={[styles.tile, style]}>
      <View>
        {target.kind === 'album' ? (
          <Artwork uri={target.album.artwork} size={72} seed={target.album.title} icon="disc" />
        ) : target.kind === 'playlist' ? (
          target.playlist.artwork ? (
            <Artwork uri={target.playlist.artwork} size={72} seed={target.playlist.name} />
          ) : (
            <Mosaic
              covers={target.playlist.covers}
              size={72}
              seed={target.playlist.name}
              rounded={radius.md}
            />
          )
        ) : (
          <View style={[styles.special, { backgroundColor: colors.accentSoft }]}>
            <Ionicons name={special as IconName} size={28} color={colors.accent} />
          </View>
        )}
        <Animated.View style={[styles.ring, { borderColor: colors.accent }, ring]} />
      </View>
      <Txt variant="caption" numberOfLines={1} style={styles.tileText}>
        {targetTitle(target)}
      </Txt>
      {!!sub && (
        <Txt variant="caption" tone="tertiary" numberOfLines={1} style={styles.tileSub}>
          {sub}
        </Txt>
      )}
    </Animated.View>
  );
}

/** Where albums and playlists are dropped: over the mini player. */
function QueueZones({ bottom }: { bottom: number }) {
  const { colors } = useTheme();
  const { width, height } = useWindowDimensions();
  const zones = useAlbumDrag((s) => s.zones);
  const hover = useAlbumDrag((s) => s.hover);
  const h = layout.miniPlayerHeight + space.md;

  useEffect(() => {
    drag.width.set(width);
    drag.zoneBottom.set(height - bottom + space.sm);
    drag.zoneTop.set(height - bottom - h);
  }, [width, height, bottom, h]);

  const zone = (i: number, icon: IconName, label: string) => (
    <View
      key={i}
      style={[
        styles.zone,
        {
          borderColor: hover === i ? colors.accent : colors.separator,
          backgroundColor: hover === i ? colors.accentSoft : 'transparent',
        },
      ]}
    >
      <Ionicons name={icon} size={22} color={hover === i ? colors.accent : colors.text} />
      <Txt
        variant="callout"
        tone={hover === i ? 'accent' : 'primary'}
        style={{ fontWeight: '700' }}
      >
        {label}
      </Txt>
    </View>
  );
  return (
    <Animated.View
      entering={SlideInDown.springify().damping(22).stiffness(240)}
      exiting={SlideOutDown.duration(motion.fast)}
      style={[styles.zones, { bottom, height: h }]}
    >
      <Glass
        style={[StyleSheet.absoluteFill, styles.zonesBg, { borderColor: colors.separator }]}
        intensity={90}
      />
      {zones === 1
        ? zone(0, 'play', 'Drop to play')
        : [zone(0, 'return-down-forward', 'Play next'), zone(1, 'list', 'Add to queue')]}
    </Animated.View>
  );
}

function Ghost({
  artwork,
  covers,
  icon,
  seed,
  count = 1,
  title,
  subtitle,
}: {
  artwork?: string | null;
  covers?: string[];
  icon?: IconName;
  seed: string;
  count?: number;
  title: string;
  subtitle: string;
}) {
  const { colors } = useTheme();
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
        {!artwork && covers ? (
          <Mosaic covers={covers} size={44} seed={seed} icon={icon} rounded={radius.sm} />
        ) : (
          <Artwork uri={artwork} size={44} seed={seed} icon={icon} />
        )}
        {count > 1 && (
          <View style={[styles.badge, { backgroundColor: colors.accent }]}>
            <Txt variant="caption" tone="onAccent" style={{ letterSpacing: 0 }}>
              {count}
            </Txt>
          </View>
        )}
      </View>
      <View style={{ maxWidth: 190 }}>
        <Txt variant="callout" numberOfLines={1} style={{ fontWeight: '600' }}>
          {title}
        </Txt>
        {!!subtitle && (
          <Txt variant="subhead" tone="secondary" numberOfLines={1}>
            {subtitle}
          </Txt>
        )}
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
    height: LABEL_H,
    paddingHorizontal: PAD,
    paddingTop: space.lg,
    fontWeight: '700',
  },
  row: { height: ROW_H, overflow: 'hidden' },
  tiles: { flexDirection: 'row', paddingHorizontal: PAD, gap: GAP, paddingTop: 4 },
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
  zones: {
    position: 'absolute',
    left: layout.gutter / 2,
    right: layout.gutter / 2,
    flexDirection: 'row',
    gap: space.sm,
    padding: space.sm,
  },
  zonesBg: {
    borderRadius: radius.xl,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  zone: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
    borderRadius: radius.lg,
    borderWidth: 2,
    borderStyle: 'dashed',
  },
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
