import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  FadeInDown,
  FadeOut,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import type { Remix } from '../../db/repos/remix';
import { absUri } from '../../lib/paths';
import { radius, space } from '../../theme/tokens';
import { Artwork, Txt } from '../../ui/primitives';

/** "2015 · Confident" → ["2015", "Confident"]. */
export function splitCaption(caption: string | undefined): { year: string; rest: string } {
  const [year = '', ...rest] = (caption ?? '').split(' · ');
  return { year, rest: rest.join(' · ') };
}

/**
 * The player's cover for a remix: it follows the mix, cross-fading to the song playing now with a
 * slow zoom, and marks which song of the mix this is. An evolution shows the era (year, album) and
 * the artist over it.
 */
export function MixArt({
  remix,
  index,
  uri,
  size,
  reduced,
}: {
  remix: Remix;
  index: number;
  /** The playing song's cover (else the remix cover). */
  uri: string | null;
  size: number;
  reduced: boolean;
}) {
  const chapters = remix.plan.chapters;
  const chapter = chapters[index];
  const zoom = useSharedValue(1);
  useEffect(() => {
    zoom.set(1);
    if (!reduced) zoom.set(withTiming(1.08, { duration: 26_000, easing: Easing.linear }));
  }, [index, reduced, zoom]);
  const zoomStyle = useAnimatedStyle(() => ({ transform: [{ scale: zoom.get() }] }));
  const era = remix.kind === 'evolution' && chapter?.caption ? splitCaption(chapter.caption) : null;

  return (
    <View style={[styles.frame, { width: size, height: size }]}>
      <Animated.View style={[StyleSheet.absoluteFill, zoomStyle]}>
        {uri ? (
          <Image
            source={{ uri: absUri(uri) }}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
            transition={{ duration: reduced ? 0 : 700, effect: 'cross-dissolve' }}
            cachePolicy="memory-disk"
          />
        ) : (
          <Artwork uri={null} size={size} seed={chapter?.title ?? 'remix'} rounded={0} />
        )}
      </Animated.View>

      {chapters.length > 1 && (
        <View style={styles.segments} pointerEvents="none">
          {chapters.map((c, i) => (
            <View
              key={`${c.trackId}-${i}`}
              style={[styles.segment, { opacity: i === index ? 1 : i < index ? 0.6 : 0.3 }]}
            />
          ))}
        </View>
      )}

      {era && (
        <Animated.View
          key={index}
          entering={reduced ? undefined : FadeInDown.duration(550)}
          exiting={reduced ? undefined : FadeOut.duration(250)}
          style={styles.era}
          pointerEvents="none"
        >
          <LinearGradient
            colors={['rgba(0,0,0,0)', 'rgba(0,0,0,0.72)']}
            style={StyleSheet.absoluteFill}
          />
          <Txt variant="display" tone="white" style={styles.year} numberOfLines={1}>
            {era.year}
          </Txt>
          {!!era.rest && (
            <Txt variant="headline" tone="white" numberOfLines={1}>
              {era.rest}
            </Txt>
          )}
          {!!chapter?.artist && (
            <Txt variant="subhead" tone="white" numberOfLines={1} style={{ opacity: 0.8 }}>
              {chapter.artist}
            </Txt>
          )}
        </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { borderRadius: radius.xl, overflow: 'hidden', backgroundColor: '#000' },
  segments: {
    position: 'absolute',
    top: space.md,
    left: space.md,
    right: space.md,
    flexDirection: 'row',
    gap: 4,
  },
  segment: { flex: 1, height: 3, borderRadius: 2, backgroundColor: '#fff' },
  era: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: space.lg,
    paddingTop: space.xxxl,
    paddingBottom: space.lg,
  },
  year: { fontSize: 44, lineHeight: 50, letterSpacing: -1 },
});
