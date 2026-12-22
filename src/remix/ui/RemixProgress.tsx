import { Ionicons } from '@expo/vector-icons';
import { useEffect } from 'react';
import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  FadeIn,
  FadeInDown,
  FadeOutDown,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';

import { useTheme } from '../../theme/ThemeProvider';
import { layout, radius, space } from '../../theme/tokens';
import { Button, Glass, Txt } from '../../ui/primitives';
import { useToast } from '../../store/toast';
import { cancelRemixJob, useRemixJob } from '../job';

const STAGES: Record<string, string> = {
  analysing: 'Listening to your songs',
  planning: 'Planning the mix',
  mixing: 'Mixing',
  saving: 'Finishing up',
};

/** The remix being made: stage, progress and Stop. */
export function RemixProgress() {
  const { colors } = useTheme();
  const job = useRemixJob();
  const spin = useSharedValue(0);
  const width = useSharedValue(0);
  useEffect(() => {
    spin.set(withRepeat(withTiming(1, { duration: 2400, easing: Easing.linear }), -1));
    return () => cancelAnimation(spin);
  }, [spin]);
  useEffect(() => {
    width.set(withTiming(job.progress, { duration: 300 }));
  }, [job.progress, width]);
  const orb = useAnimatedStyle(() => ({ transform: [{ rotate: `${spin.get() * 360}deg` }] }));
  const bar = useAnimatedStyle(() => ({ width: `${Math.round(width.get() * 1000) / 10}%` }));
  const detail =
    job.stage === 'analysing' && job.total
      ? `${job.done} of ${job.total} songs · tempo, beats, key and hooks`
      : job.stage === 'mixing'
        ? 'Beat-matching, blending and adding effects'
        : job.stage === 'planning'
          ? 'Choosing the order, the best parts and the transitions'
          : '';
  return (
    <View style={styles.progress}>
      <Animated.View entering={FadeIn} style={{ alignItems: 'center', gap: space.md }}>
        <Animated.View style={[styles.orb, { borderColor: colors.accent }, orb]}>
          <Ionicons name="color-wand" size={40} color={colors.accent} />
        </Animated.View>
        {!!job.title && (
          <Txt variant="subhead" tone="secondary" style={{ textAlign: 'center' }} numberOfLines={1}>
            {job.title}
          </Txt>
        )}
        <Txt variant="title" style={{ textAlign: 'center' }}>
          {STAGES[job.stage ?? 'analysing']}
        </Txt>
        {!!detail && (
          <Txt variant="subhead" tone="secondary" style={{ textAlign: 'center' }}>
            {detail}
          </Txt>
        )}
        <View style={[styles.bar, { backgroundColor: colors.fill }]}>
          <Animated.View style={[styles.fill, { backgroundColor: colors.accent }, bar]} />
        </View>
        <Txt variant="caption" tone="tertiary" style={{ textAlign: 'center' }}>
          You can close this. musica lets you know when it’s ready.
        </Txt>
        <Button title="Stop" kind="secondary" onPress={cancelRemixJob} />
      </Animated.View>
    </View>
  );
}

/**
 * A small pill above the mini player on every screen while a remix is being made in the
 * background; tap it for the details and Stop. Steps aside while a toast is showing.
 */
export function RemixPill({ bottom }: { bottom: number }) {
  const { colors } = useTheme();
  const running = useRemixJob((s) => s.running);
  const progress = useRemixJob((s) => s.progress);
  const title = useRemixJob((s) => s.title);
  const toastShown = useToast((s) => !!s.toast);
  const spin = useSharedValue(0);
  useEffect(() => {
    if (!running) return;
    spin.set(withRepeat(withTiming(1, { duration: 2400, easing: Easing.linear }), -1));
    return () => cancelAnimation(spin);
  }, [spin, running]);
  const orb = useAnimatedStyle(() => ({ transform: [{ rotate: `${spin.get() * 360}deg` }] }));
  if (!running || toastShown) return null;
  const pct = Math.round(progress * 100);
  return (
    <View
      pointerEvents="box-none"
      style={[
        StyleSheet.absoluteFill,
        { justifyContent: 'flex-end', alignItems: 'flex-end', paddingBottom: bottom },
      ]}
    >
      <Animated.View
        entering={FadeInDown.springify().damping(18)}
        exiting={FadeOutDown.duration(160)}
        style={{ marginRight: layout.gutter }}
      >
        <Pressable
          onPress={() => router.push('/remix/new')}
          accessibilityRole="button"
          accessibilityLabel={`Making ${title ?? 'a remix'}, ${pct}%`}
          accessibilityHint="Shows the remix being made"
        >
          <Glass intensity={60} style={[styles.pill, { borderColor: colors.separator }]}>
            <Animated.View style={[styles.pillOrb, { borderColor: colors.accent }, orb]}>
              <Ionicons name="color-wand" size={14} color={colors.accent} />
            </Animated.View>
            <Txt variant="callout" style={{ fontWeight: '600' }}>
              Remixing · {pct}%
            </Txt>
          </Glass>
        </Pressable>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingVertical: space.sm,
    paddingLeft: space.sm,
    paddingRight: space.md,
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  pillOrb: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
  },
  progress: { flex: 1, justifyContent: 'center', padding: layout.gutter * 1.5 },
  orb: {
    width: 96,
    height: 96,
    borderRadius: 48,
    borderWidth: 2,
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
  },
  bar: {
    alignSelf: 'stretch',
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
    marginTop: space.md,
  },
  fill: { height: 6, borderRadius: 3 },
});
