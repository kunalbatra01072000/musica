import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { router, usePathname } from 'expo-router';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, {
  Extrapolation,
  FadeIn,
  FadeOut,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';

import { backdrop, parseHex, type Palette } from '../../lib/color';
import { absUri } from '../../lib/paths';
import { useTheme } from '../../theme/ThemeProvider';
import { layout, motion, radius, space } from '../../theme/tokens';
import { goToArtist, openTrackActions, toggleFavorite } from '../../ui/actions';
import { openRatingSheet } from '../../ui/rating';
import { Tip } from '../../ui/TipCard';
import { useLyricsWriting } from '../../lyrics/generateFlow';
import { useStudio } from '../../studio/model';
import { sing } from '../../studio/sing';
import { PrepRing } from '../../studio/ui/PrepRing';
import { isRemixTrack, useMixArt, useMixNow } from '../../remix/useRemix';
import { MixArt } from '../../remix/ui/MixArt';
import { Artwork, Glass, haptic, IconButton, PressableScale, Txt } from '../../ui/primitives';
import { cycleRepeat, isRecording, next, previous, togglePlay, toggleShuffle } from '../engine';
import { AirPlayButton } from './AirPlayButton';
import { LyricsPanel } from './LyricsPanel';
import { ChaptersPanel, SkipButton, SpeedButton, useCurrentChapter } from './LongForm';
import { QueuePanel } from './QueuePanel';
import { Scrubber } from './Scrubber';
import { TagPills } from './TagPills';
import { SleepButton } from './SleepTimer';
import { useCurrentTrack, usePlayer, usePlayerOpen } from '../store';

type Panel = 'art' | 'lyrics' | 'queue' | 'chapters';

const rgba = (hex: string, a: number) => {
  const [r, g, b] = parseHex(hex);
  return `rgba(${r},${g},${b},${a})`;
};

export function PlayerOverlay({ bottomOffset }: { bottomOffset: number }) {
  const track = useCurrentTrack();
  const playing = usePlayer((s) => s.playing);
  const context = usePlayer((s) => s.context);
  // Lyrics for every song is writing this song's lyrics right now.
  const writingLyrics = useLyricsWriting(track?.id) !== null;
  const studio = useStudio((s) => s.enabled);
  const recording = !!track && isRecording(track);
  const { height, width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useTheme();
  const reduced = useReducedMotion();
  const p = useSharedValue(0); // 0 = mini, 1 = full
  const [expanded, setExpanded] = useState(false);
  const [panel, setPanel] = useState<Panel>('art');
  const chapter = useCurrentChapter();
  const mixNow = useMixNow();
  const longForm = !!track?.longForm;
  // A remix shows the song playing in it now: its cover, and its colours for the backdrop.
  const mixArt = useMixArt(mixNow?.remix ?? null);
  const nowArt = mixNow ? mixArt?.get(mixNow.chapter.trackId) : undefined;
  const art = nowArt?.artwork ?? track?.artwork ?? null;
  const paletteJson = nowArt?.palette ?? track?.palette;

  let palette: Palette | null = null;
  try {
    palette = paletteJson ? (JSON.parse(paletteJson) as Palette) : null;
  } catch {
    palette = null;
  }
  const tint = backdrop(palette?.base ?? '#2A2A35', true);

  const open = () => {
    setExpanded(true);
    p.set(reduced ? withTiming(1, { duration: 150 }) : withSpring(1, motion.softSpring));
  };
  const close = () => {
    p.set(reduced ? withTiming(0, { duration: 150 }) : withSpring(0, motion.softSpring));
    setExpanded(false);
  };

  // Any navigation (a menu action, a toast's button, a notification) collapses the full player,
  // so the new screen isn't hidden behind it.
  const pathname = usePathname();
  const [seenPath, setSeenPath] = useState(pathname);
  if (pathname !== seenPath) {
    setSeenPath(pathname);
    if (expanded) setExpanded(false);
  }
  useEffect(() => {
    if (!expanded)
      p.set(reduced ? withTiming(0, { duration: 150 }) : withSpring(0, motion.softSpring));
  }, [expanded, p, reduced]);

  useEffect(() => {
    if (!expanded) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      p.set(withSpring(0, motion.softSpring));
      setExpanded(false);
      return true;
    });
    return () => sub.remove();
  }, [expanded, p]);

  // Opened from elsewhere on a panel ("show lyrics" by voice).
  useEffect(
    () =>
      usePlayerOpen.subscribe((s, prev) => {
        if (s.seq === prev.seq || !usePlayer.getState().queue.length) return;
        setPanel(s.panel);
        setExpanded(true);
        p.set(reduced ? withTiming(1, { duration: 150 }) : withSpring(1, motion.softSpring));
      }),
    [p, reduced],
  );

  // Collapse when the queue is cleared.
  useEffect(
    () =>
      usePlayer.subscribe((s, prev) => {
        if (!s.queue.length && prev.queue.length) {
          p.set(0);
          setExpanded(false);
          setPanel('art');
        }
      }),
    [p],
  );

  const travel = height;
  // Swipe left for the next song, right for the previous one (mini player and artwork).
  const skip = (dir: number) => {
    haptic.tap();
    void (dir > 0 ? next() : previous());
  };
  const SKIP_DX = 70;
  const miniX = useSharedValue(0);
  const axis = useSharedValue(0); // 0 = undecided, 1 = vertical (open), 2 = horizontal (skip)
  const miniPan = usePanGesture({
    activeOffsetY: [-10, 10],
    activeOffsetX: [-12, 12],
    onActivate: () => {
      axis.set(0);
    },
    onUpdate: (e) => {
      if (axis.get() === 0) axis.set(Math.abs(e.translationX) > Math.abs(e.translationY) ? 2 : 1);
      if (axis.get() === 2) {
        miniX.set(e.translationX);
        return;
      }
      p.set(Math.min(1, Math.max(0, -e.translationY / (travel * 0.7))));
    },
    onDeactivate: (e) => {
      if (axis.get() === 2) {
        if (Math.abs(e.translationX) > SKIP_DX || Math.abs(e.velocityX) > 700)
          scheduleOnRN(skip, e.translationX < 0 ? 1 : -1);
        miniX.set(withSpring(0, motion.spring));
        return;
      }
      if (p.get() > 0.2 || e.velocityY < -600) scheduleOnRN(open);
      else p.set(withSpring(0, motion.spring));
    },
  });
  const artX = useSharedValue(0);
  const artPan = usePanGesture({
    activeOffsetX: [-15, 15],
    failOffsetY: [-15, 15],
    onUpdate: (e) => {
      artX.set(e.translationX);
    },
    onDeactivate: (e) => {
      if (Math.abs(e.translationX) > SKIP_DX || Math.abs(e.velocityX) > 700)
        scheduleOnRN(skip, e.translationX < 0 ? 1 : -1);
      artX.set(withSpring(0, motion.spring));
    },
  });
  const fullPan = usePanGesture({
    activeOffsetY: 12,
    failOffsetX: [-20, 20],
    onUpdate: (e) => {
      p.set(Math.min(1, Math.max(0, 1 - e.translationY / travel)));
    },
    onDeactivate: (e) => {
      if (p.get() < 0.8 || e.velocityY > 800) scheduleOnRN(close);
      else p.set(withSpring(1, motion.spring));
    },
  });

  const sheetStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: interpolate(p.get(), [0, 1], [travel, 0], Extrapolation.CLAMP) }],
    borderRadius: interpolate(p.get(), [0.9, 1], [radius.xxl, 0], Extrapolation.CLAMP),
  }));
  const miniStyle = useAnimatedStyle(() => ({
    opacity: interpolate(p.get(), [0, 0.25], [1, 0], Extrapolation.CLAMP),
    transform: [{ translateY: interpolate(p.get(), [0, 1], [0, -60], Extrapolation.CLAMP) }],
  }));
  const artScale = useSharedValue(1);
  useEffect(() => {
    artScale.set(withSpring(playing ? 1 : 0.86, motion.softSpring));
  }, [playing, artScale]);
  const artStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: artX.get() }, { scale: artScale.get() }],
    opacity: interpolate(Math.abs(artX.get()), [0, 160], [1, 0.5], Extrapolation.CLAMP),
  }));
  const miniContentStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: miniX.get() }],
    opacity: interpolate(Math.abs(miniX.get()), [0, 140], [1, 0.4], Extrapolation.CLAMP),
  }));

  if (!track) return null;

  const artSize = Math.min(width - space.xxl * 2, height * 0.42);
  // The chapters panel only exists for long-form tracks.
  const shown: Panel = panel === 'chapters' && !longForm ? 'art' : panel;
  const showArt = shown === 'art';

  return (
    <>
      {/* Mini player */}
      <Animated.View
        style={[styles.miniWrap, { bottom: bottomOffset }, miniStyle]}
        pointerEvents={expanded ? 'none' : 'auto'}
      >
        <GestureDetector gesture={miniPan}>
          <Pressable
            onPress={open}
            accessibilityRole="button"
            accessibilityLabel={`Now playing ${track.title}. Open player`}
          >
            <Animated.View style={miniContentStyle}>
              <Glass intensity={70} style={[styles.mini, { borderColor: colors.separator }]}>
                <View
                  style={[
                    StyleSheet.absoluteFill,
                    { backgroundColor: rgba(tint, isDark ? 0.35 : 0.12) },
                  ]}
                />
                <Artwork
                  uri={art}
                  size={44}
                  seed={track.album ?? track.title}
                  rounded={radius.md}
                />
                <View style={{ flex: 1 }}>
                  <Txt variant="callout" numberOfLines={1} style={{ fontWeight: '600' }}>
                    {track.title}
                  </Txt>
                  <Txt variant="subhead" tone="secondary" numberOfLines={1}>
                    {mixNow ? `♫ ${mixNow.chapter.title}` : track.artist}
                  </Txt>
                </View>
                <IconButton
                  name={playing ? 'pause' : 'play'}
                  size={26}
                  label={playing ? 'Pause' : 'Play'}
                  onPress={() => void togglePlay()}
                />
                <IconButton
                  name="play-forward"
                  size={24}
                  label="Next"
                  onPress={() => void next()}
                />
                <MiniProgress color={palette?.accent ?? colors.accent} />
              </Glass>
            </Animated.View>
          </Pressable>
        </GestureDetector>
      </Animated.View>

      {/* Full player */}
      <Animated.View style={[styles.full, sheetStyle]} pointerEvents={expanded ? 'auto' : 'none'}>
        <View style={[StyleSheet.absoluteFill, { backgroundColor: tint }]} />
        {art && (
          <Image
            source={{ uri: absUri(art) }}
            style={[StyleSheet.absoluteFill, { opacity: 0.55 }]}
            blurRadius={70}
            contentFit="cover"
            transition={400}
          />
        )}
        <LinearGradient
          colors={[rgba(tint, 0.35), rgba(tint, 0.75), rgba('#000000', 0.85)]}
          locations={[0, 0.55, 1]}
          style={StyleSheet.absoluteFill}
        />

        <GestureDetector gesture={fullPan}>
          <View style={{ paddingTop: insets.top + 6 }}>
            <View style={styles.grabber} />
            <View style={styles.topBar}>
              <IconButton name="chevron-down" label="Close player" color="#fff" onPress={close} />
              <Txt
                variant="caption"
                tone="white"
                style={{ opacity: 0.7, textTransform: 'uppercase' }}
                numberOfLines={1}
              >
                {context ?? 'Now playing'}
              </Txt>
              <IconButton
                name="ellipsis-horizontal"
                label="More"
                color="#fff"
                onPress={() => openTrackActions(track, { beforeNavigate: close })}
              />
            </View>
          </View>
        </GestureDetector>

        <View style={{ flex: 1 }}>
          {showArt ? (
            <View style={styles.artArea}>
              <GestureDetector gesture={artPan}>
                <Animated.View
                  style={[styles.artShadow, artStyle]}
                  accessibilityHint="Swipe left for the next song, right for the previous one"
                >
                  {mixNow ? (
                    <MixArt
                      remix={mixNow.remix}
                      index={mixNow.index}
                      uri={art}
                      size={artSize}
                      reduced={reduced}
                    />
                  ) : (
                    <Artwork
                      uri={track.artwork}
                      size={artSize}
                      seed={track.album ?? track.title}
                      rounded={radius.xl}
                      transition={300}
                    />
                  )}
                </Animated.View>
              </GestureDetector>
            </View>
          ) : (
            <Animated.View
              entering={FadeIn.duration(200)}
              exiting={FadeOut.duration(120)}
              style={{ flex: 1 }}
            >
              <View style={styles.compactHeader}>
                <Artwork uri={art} size={52} seed={track.album ?? track.title} />
                <View style={{ flex: 1 }}>
                  <Txt variant="headline" tone="white" numberOfLines={1}>
                    {track.title}
                  </Txt>
                  <Txt variant="subhead" tone="white" numberOfLines={1} style={{ opacity: 0.7 }}>
                    {track.artist}
                  </Txt>
                </View>
              </View>
              {shown === 'lyrics' ? (
                <LyricsPanel
                  track={track}
                  onEdit={() => {
                    close();
                    router.push(`/lyrics/${track.id}`);
                  }}
                />
              ) : shown === 'chapters' ? (
                <ChaptersPanel />
              ) : (
                <QueuePanel />
              )}
            </Animated.View>
          )}
        </View>

        <View style={[styles.controlsArea, { paddingBottom: insets.bottom + space.lg }]}>
          {showArt && (
            <View style={styles.titleRow}>
              <Pressable
                style={{ flex: 1 }}
                onPress={() => {
                  if (mixNow) {
                    close();
                    router.push(`/remix/${track.id}`);
                  } else void goToArtist(track, close);
                }}
              >
                <Txt variant="title" tone="white" numberOfLines={1}>
                  {track.title}
                </Txt>
                <Txt variant="callout" tone="white" numberOfLines={1} style={{ opacity: 0.7 }}>
                  {mixNow
                    ? `In the mix: ${mixNow.chapter.title}${
                        mixNow.remix.kind === 'evolution'
                          ? ''
                          : mixNow.chapter.caption
                            ? ` · ${mixNow.chapter.caption}`
                            : mixNow.chapter.artist
                              ? ` · ${mixNow.chapter.artist}`
                              : ''
                      }`
                    : longForm && chapter.title
                      ? chapter.title
                      : track.artist}
                </Txt>
              </Pressable>
              {!recording && (
                <IconButton
                  name={track.favorite ? 'heart' : 'heart-outline'}
                  label={track.favorite ? 'Unlove' : 'Love'}
                  color={track.favorite ? (palette?.accent ?? '#fff') : '#fff'}
                  onPress={() => void toggleFavorite([track.id], !track.favorite)}
                  onLongPress={() => openRatingSheet([track.id], track.rating ?? 0, track.title)}
                  hint="Long press to rate"
                />
              )}
            </View>
          )}
          {expanded && showArt && !mixNow && !longForm && !recording && !isRemixTrack(track) && (
            <TagPills trackId={track.id} title={track.title} reduced={reduced} />
          )}
          {expanded && showArt && !recording && (
            <Tip id="player" onDark style={{ marginBottom: space.sm }} />
          )}
          <Scrubber color="#fff" />
          <Transport longForm={longForm} />
          <View style={styles.bottomRow}>
            {longForm && <SpeedButton />}
            {studio && !recording && !longForm && !isRemixTrack(track) && (
              <View>
                <IconButton
                  name="mic-outline"
                  label="Sing"
                  color="#fff"
                  onPress={() => void sing(track, close)}
                />
                <PrepRing trackId={track.id} />
              </View>
            )}
            <View>
              <IconButton
                name={shown === 'lyrics' ? 'chatbubble-ellipses' : 'chatbubble-ellipses-outline'}
                label={writingLyrics ? 'Lyrics, being written' : 'Lyrics'}
                color="#fff"
                onPress={() => setPanel(shown === 'lyrics' ? 'art' : 'lyrics')}
              />
              {writingLyrics && (
                <View pointerEvents="none" style={styles.lyricsBadge}>
                  <ActivityIndicator
                    size="small"
                    color="#fff"
                    style={{ transform: [{ scale: 0.6 }] }}
                  />
                </View>
              )}
            </View>
            {longForm && chapter.count > 0 && (
              <IconButton
                name={shown === 'chapters' ? 'bookmarks' : 'bookmarks-outline'}
                label="Chapters"
                color="#fff"
                onPress={() => setPanel(shown === 'chapters' ? 'art' : 'chapters')}
              />
            )}
            <AirPlayButton color="#fff" activeColor={palette?.accent ?? '#fff'} />
            {!recording && <SleepButton activeColor={palette?.accent ?? '#fff'} />}
            <IconButton
              name={shown === 'queue' ? 'list-circle' : 'list'}
              label="Queue"
              color="#fff"
              onPress={() => setPanel(shown === 'queue' ? 'art' : 'queue')}
            />
          </View>
        </View>
      </Animated.View>
    </>
  );
}

function Transport({ longForm }: { longForm: boolean }) {
  const playing = usePlayer((s) => s.playing);
  const shuffle = usePlayer((s) => s.shuffle);
  const repeat = usePlayer((s) => s.repeat);
  const dim = 'rgba(255,255,255,0.5)';
  return (
    <View style={styles.transport}>
      {longForm ? (
        <SkipButton seconds={-15} />
      ) : (
        <IconButton
          name="shuffle"
          size={22}
          label={shuffle ? 'Shuffle on' : 'Shuffle off'}
          color={shuffle ? '#fff' : dim}
          onPress={() => void toggleShuffle()}
        />
      )}
      <IconButton
        name="play-back"
        size={34}
        label="Previous"
        color="#fff"
        onPress={() => void previous()}
      />
      <PressableScale
        onPress={() => {
          haptic.impact();
          void togglePlay();
        }}
        scaleTo={0.9}
        style={styles.playBtn}
        accessibilityRole="button"
        accessibilityLabel={playing ? 'Pause' : 'Play'}
      >
        <Ionicons
          name={playing ? 'pause' : 'play'}
          size={34}
          color="#111"
          style={{ marginLeft: playing ? 0 : 4 }}
        />
      </PressableScale>
      <IconButton
        name="play-forward"
        size={34}
        label="Next"
        color="#fff"
        onPress={() => void next()}
      />
      {longForm ? (
        <SkipButton seconds={30} />
      ) : (
        <View>
          <IconButton
            name="repeat"
            size={22}
            label={`Repeat ${repeat}`}
            color={repeat === 'off' ? dim : '#fff'}
            onPress={() => void cycleRepeat()}
          />
          {repeat === 'one' && (
            <View style={styles.badge}>
              <Txt variant="caption" style={{ color: '#111', fontSize: 9, lineHeight: 11 }}>
                1
              </Txt>
            </View>
          )}
        </View>
      )}
    </View>
  );
}

function MiniProgress({ color }: { color: string }) {
  const position = usePlayer((s) => s.position);
  const duration = usePlayer((s) => s.duration);
  const pct = duration > 0 ? Math.min(100, (position / duration) * 100) : 0;
  return (
    <View style={styles.miniTrack} pointerEvents="none">
      <View style={{ width: `${pct}%`, height: 2, backgroundColor: color }} />
    </View>
  );
}

export const MINI_TOTAL = layout.miniPlayerHeight + space.sm;

const styles = StyleSheet.create({
  miniWrap: { position: 'absolute', left: space.sm + 2, right: space.sm + 2 },
  mini: {
    height: layout.miniPlayerHeight,
    borderRadius: radius.xl,
    overflow: 'hidden',
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 10,
    paddingRight: 4,
    gap: space.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  miniTrack: {
    position: 'absolute',
    left: 14,
    right: 14,
    bottom: 0,
    height: 2,
    backgroundColor: 'rgba(127,127,127,0.2)',
  },
  full: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    overflow: 'hidden',
    backgroundColor: '#000',
  },
  grabber: {
    alignSelf: 'center',
    width: 38,
    height: 5,
    borderRadius: 3,
    backgroundColor: 'rgba(255,255,255,0.35)',
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: space.sm,
  },
  artArea: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  artShadow: {
    shadowColor: '#000',
    shadowOpacity: 0.45,
    shadowRadius: 30,
    shadowOffset: { width: 0, height: 18 },
    elevation: 18,
    borderRadius: radius.xl,
  },
  compactHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.xl,
    paddingVertical: space.md,
  },
  controlsArea: { paddingHorizontal: space.xxl, gap: space.md },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  transport: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: space.xs,
  },
  playBtn: {
    width: 74,
    height: 74,
    borderRadius: 37,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  bottomRow: { flexDirection: 'row', justifyContent: 'space-around', marginTop: space.xs },
  lyricsBadge: {
    position: 'absolute',
    top: -2,
    right: -4,
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: 'rgba(0,0,0,0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  badge: {
    position: 'absolute',
    right: 6,
    top: 6,
    width: 13,
    height: 13,
    borderRadius: 7,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
