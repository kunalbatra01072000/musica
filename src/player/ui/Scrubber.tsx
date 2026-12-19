import { useEffect, useState } from 'react';
import { type LayoutChangeEvent, StyleSheet, View } from 'react-native';
import {
  GestureDetector,
  usePanGesture,
  useSimultaneousGestures,
  useTapGesture,
} from 'react-native-gesture-handler';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { fmtTime, Txt } from '../../ui/primitives';
import { seek } from '../engine';
import { usePlayer } from '../store';

/** Progress bar that follows playback smoothly and supports tap/drag seeking. */
export function Scrubber({
  color = '#fff',
  trackColor = 'rgba(255,255,255,0.25)',
}: {
  color?: string;
  trackColor?: string;
}) {
  const position = usePlayer((s) => s.position);
  const duration = usePlayer((s) => s.duration);
  const [width, setWidth] = useState(1);
  const [dragLabel, setDragLabel] = useState<number | null>(null);
  const progress = useSharedValue(0);
  const dragging = useSharedValue(false);
  const thick = useSharedValue(0);

  useEffect(() => {
    if (dragging.get()) return;
    const target = duration > 0 ? Math.min(1, position / duration) : 0;
    // Big jumps (track change / seek) snap; small ones glide between 250 ms status updates.
    if (Math.abs(target - progress.get()) * duration > 1.5) progress.set(target);
    else progress.set(withTiming(target, { duration: 260, easing: Easing.linear }));
  }, [position, duration, dragging, progress]);

  const commit = (fraction: number) => {
    setDragLabel(null);
    void seek(fraction * duration);
  };
  const preview = (fraction: number) => setDragLabel(fraction * duration);

  const pan = usePanGesture({
    hitSlop: { top: 16, bottom: 16 },
    onBegin: () => {
      dragging.set(true);
      thick.set(withSpring(1));
    },
    onUpdate: (e) => {
      progress.set(Math.min(1, Math.max(0, e.x / width)));
      scheduleOnRN(preview, progress.get());
    },
    onFinalize: (e) => {
      if (!e.canceled) scheduleOnRN(commit, progress.get());
      dragging.set(false);
      thick.set(withSpring(0));
    },
  });
  const tap = useTapGesture({
    hitSlop: { top: 16, bottom: 16 },
    onActivate: (e) => {
      progress.set(Math.min(1, Math.max(0, e.x / width)));
      scheduleOnRN(commit, progress.get());
    },
  });
  const gesture = useSimultaneousGestures(pan, tap);

  const fill = useAnimatedStyle(() => ({ width: `${progress.get() * 100}%` }));
  const bar = useAnimatedStyle(() => ({ height: 4 + thick.get() * 4, borderRadius: 4 }));
  const knob = useAnimatedStyle(() => ({
    left: progress.get() * width - 7,
    transform: [{ scale: 0.6 + thick.get() * 0.6 }],
    opacity: 0.4 + thick.get() * 0.6,
  }));

  const shown = dragLabel ?? position;
  return (
    <View>
      <GestureDetector gesture={gesture}>
        <View
          style={styles.hit}
          onLayout={(e: LayoutChangeEvent) => setWidth(Math.max(1, e.nativeEvent.layout.width))}
        >
          <Animated.View style={[styles.track, { backgroundColor: trackColor }, bar]}>
            <Animated.View style={[styles.fill, { backgroundColor: color }, fill]} />
          </Animated.View>
          <Animated.View style={[styles.knob, { backgroundColor: color }, knob]} />
        </View>
      </GestureDetector>
      <View style={styles.times}>
        <Txt variant="caption" tone="white" style={styles.time}>
          {fmtTime(shown)}
        </Txt>
        <Txt variant="caption" tone="white" style={styles.time}>
          -{fmtTime(Math.max(0, duration - shown))}
        </Txt>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  hit: { height: 24, justifyContent: 'center' },
  track: { overflow: 'hidden', width: '100%' },
  fill: { height: '100%' },
  knob: { position: 'absolute', width: 14, height: 14, borderRadius: 7 },
  times: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 2 },
  time: { opacity: 0.7, fontVariant: ['tabular-nums'] },
});
