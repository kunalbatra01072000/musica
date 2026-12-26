import { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';

import { usePrepare } from '../prepare';

/**
 * A ring around a Sing (mic) button while its song is getting ready for karaoke: spinning while
 * it's being prepared, dim while it waits its turn. Renders nothing otherwise.
 */
export function PrepRing({ trackId, size = 44 }: { trackId: number; size?: number }) {
  const state = usePrepare((s) =>
    s.current?.trackId === trackId
      ? 'running'
      : s.queue.some((q) => q.trackId === trackId)
        ? 'queued'
        : null,
  );
  // Whole percent only, so the ring re-renders at most 100 times per song.
  const pct = usePrepare((s) =>
    s.current?.trackId === trackId ? Math.round(s.progress * 100) : null,
  );
  const spin = useSharedValue(0);

  useEffect(() => {
    if (state !== 'running') {
      cancelAnimation(spin);
      return;
    }
    spin.set(0);
    spin.set(withRepeat(withTiming(360, { duration: 1100, easing: Easing.linear }), -1, false));
    return () => cancelAnimation(spin);
  }, [state, spin]);

  const arc = useAnimatedStyle(() => ({ transform: [{ rotate: `${spin.get()}deg` }] }));

  if (!state) return null;
  const ring = { width: size, height: size, borderRadius: size / 2 };
  return (
    <View pointerEvents="none" style={styles.wrap}>
      <View style={ring}>
        <View style={[styles.ring, ring, state === 'queued' && styles.queued]} />
        {state === 'running' && <Animated.View style={[styles.ring, styles.arc, ring, arc]} />}
        {state === 'running' && pct !== null && (
          <View style={styles.badge}>
          <Text style={styles.badgeText} accessibilityLabel={`Getting ready, ${pct}%`}>
              {pct}%
            </Text>
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // Centred over the button it decorates.
  wrap: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ring: { position: 'absolute', borderWidth: 2.5, borderColor: 'rgba(255,255,255,0.18)' },
  queued: { borderColor: 'rgba(255,255,255,0.45)', borderStyle: 'dashed' },
  badge: {
    position: 'absolute',
    bottom: -7,
    alignSelf: 'center',
    paddingHorizontal: 4,
    borderRadius: 6,
    backgroundColor: 'rgba(0,0,0,0.7)',
  },
  badgeText: { color: '#fff', fontSize: 9, lineHeight: 12, fontWeight: '700' },
  arc: { borderColor: 'transparent', borderTopColor: '#fff', borderRightColor: '#fff' },
});
