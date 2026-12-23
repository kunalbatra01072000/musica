import { useEffect, useState } from 'react';
import { type LayoutChangeEvent, StyleSheet, View } from 'react-native';
import {
  GestureDetector,
  usePanGesture,
  useSimultaneousGestures,
  useTapGesture,
} from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { useTheme } from '../theme/ThemeProvider';

/**
 * A 0..1 slider; `onChange` fires while dragging (throttled to changes of 1%). With `steps` the knob
 * snaps to that many evenly spaced positions.
 */
export function Slider({
  value,
  onChange,
  onDone,
  color,
  trackColor,
  steps,
  accessibilityLabel,
}: {
  value: number;
  onChange: (v: number) => void;
  onDone?: (v: number) => void;
  color?: string;
  trackColor?: string;
  steps?: number;
  accessibilityLabel: string;
}) {
  const { colors } = useTheme();
  const [width, setWidth] = useState(1);
  const progress = useSharedValue(value);
  const dragging = useSharedValue(false);
  const active = useSharedValue(0);
  const last = useSharedValue(Math.round(value * 100));

  useEffect(() => {
    if (!dragging.get()) progress.set(value);
  }, [value, dragging, progress]);

  const snap = (v: number) => {
    'worklet';
    return steps && steps > 1 ? Math.round(v * (steps - 1)) / (steps - 1) : v;
  };
  const emit = (v: number) => onChange(v);
  const done = (v: number) => onDone?.(v);

  const pan = usePanGesture({
    hitSlop: { top: 14, bottom: 14 },
    onBegin: () => {
      dragging.set(true);
      active.set(withSpring(1));
    },
    onUpdate: (e) => {
      const v = snap(Math.min(1, Math.max(0, e.x / width)));
      progress.set(v);
      const pct = Math.round(v * 100);
      if (pct !== last.get()) {
        last.set(pct);
        scheduleOnRN(emit, pct / 100);
      }
    },
    onFinalize: () => {
      dragging.set(false);
      active.set(withSpring(0));
      scheduleOnRN(done, progress.get());
    },
  });
  const tap = useTapGesture({
    hitSlop: { top: 14, bottom: 14 },
    onActivate: (e) => {
      const v = snap(Math.min(1, Math.max(0, e.x / width)));
      progress.set(v);
      scheduleOnRN(emit, v);
      scheduleOnRN(done, v);
    },
  });
  const gesture = useSimultaneousGestures(pan, tap);

  const fill = useAnimatedStyle(() => ({ width: `${progress.get() * 100}%` }));
  const knob = useAnimatedStyle(() => ({
    left: progress.get() * width - 11,
    transform: [{ scale: 1 + active.get() * 0.15 }],
  }));

  return (
    <GestureDetector gesture={gesture}>
      <View
        style={styles.hit}
        onLayout={(e: LayoutChangeEvent) => setWidth(Math.max(1, e.nativeEvent.layout.width))}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={accessibilityLabel}
        accessibilityValue={{ min: 0, max: 100, now: Math.round(value * 100) }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => {
          const v = Math.min(
            1,
            Math.max(0, value +
                (e.nativeEvent.actionName === 'increment' ? 1 : -1) *
                  (steps && steps > 1 ? 1 / (steps - 1) : 0.1)),
          );
          onChange(v);
          onDone?.(v);
        }}
      >
        <View style={[styles.track, { backgroundColor: trackColor ?? colors.fill }]}>
          <Animated.View style={[styles.fill, { backgroundColor: color ?? colors.accent }, fill]} />
        </View>
        <Animated.View style={[styles.knob, knob]} />
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  hit: { height: 32, justifyContent: 'center' },
  track: { height: 6, borderRadius: 3, overflow: 'hidden' },
  fill: { height: 6 },
  knob: {
    position: 'absolute',
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: '#fff',
    shadowColor: '#000',
    shadowOpacity: 0.25,
    shadowRadius: 3,
    shadowOffset: { width: 0, height: 1 },
    elevation: 3,
  },
});
