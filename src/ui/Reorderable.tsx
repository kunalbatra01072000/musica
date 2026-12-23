import { Ionicons } from '@expo/vector-icons';
import { type ReactNode, useEffect } from 'react';
import { ScrollView, type StyleProp, View, type ViewStyle } from 'react-native';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import Animated, {
  FadeOut,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { motion } from '../theme/tokens';
import { haptic } from './primitives';

type Positions = Record<string, number>;

const clamp = (v: number, lo: number, hi: number) => {
  'worklet';
  return Math.min(Math.max(v, lo), hi);
};

function Row({
  id,
  index,
  positions,
  count,
  rowHeight,
  onDrop,
  children,
  handleColor,
  rowColor,
}: {
  id: string;
  /** Where the row is in the list now (used until the shared positions catch up). */
  index: number;
  positions: SharedValue<Positions>;
  count: number;
  rowHeight: number;
  onDrop: (id: string, to: number) => void;
  children: ReactNode;
  handleColor: string;
  rowColor?: string;
}) {
  const top = useSharedValue((positions.get()[id] ?? index) * rowHeight);
  const dragging = useSharedValue(false);
  const startTop = useSharedValue(0);
  const buzz = () => haptic.impact();

  useAnimatedReaction(
    () => positions.get()[id] ?? index,
    (pos, prev) => {
      if (pos !== prev && !dragging.get()) top.set(withSpring(pos * rowHeight, motion.spring));
    },
  );

  const pan = usePanGesture({
    activateAfterLongPress: 0,
    onActivate: () => {
      dragging.set(true);
      startTop.set(top.get());
      scheduleOnRN(buzz);
    },
    onUpdate: (e) => {
      top.set(clamp(startTop.get() + e.translationY, 0, (count - 1) * rowHeight));
      const to = clamp(Math.round(top.get() / rowHeight), 0, count - 1);
      const from = positions.get()[id] ?? 0;
      if (to !== from) {
        const next: Positions = { ...positions.get() };
        for (const key in next) {
          const p = next[key]!;
          if (key === id) continue;
          if (from < to && p > from && p <= to) next[key] = p - 1;
          else if (from > to && p >= to && p < from) next[key] = p + 1;
        }
        next[id] = to;
        positions.set(next);
      }
    },
    onDeactivate: () => {
      const to = positions.get()[id] ?? 0;
      top.set(
        withSpring(to * rowHeight, motion.spring, () => {
          dragging.set(false);
        }),
      );
      scheduleOnRN(onDrop, id, to);
    },
  });

  const style = useAnimatedStyle(() => ({
    position: 'absolute',
    left: 0,
    right: 0,
    height: rowHeight,
    top: top.get(),
    zIndex: dragging.get() ? 10 : 0,
    transform: [{ scale: withSpring(dragging.get() ? 1.02 : 1) }],
    shadowOpacity: withSpring(dragging.get() ? 0.25 : 0),
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
  }));

  return (
    <Animated.View
      exiting={FadeOut.duration(motion.fast)}
      style={[style, rowColor ? { backgroundColor: rowColor } : null]}
    >
      <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center' }}>
        <View style={{ flex: 1 }}>{children}</View>
        <GestureDetector gesture={pan}>
          <View
            style={{ paddingHorizontal: 16, height: rowHeight, justifyContent: 'center' }}
            accessibilityLabel="Reorder"
          >
            <Ionicons name="reorder-three" size={24} color={handleColor} />
          </View>
        </GestureDetector>
      </View>
    </Animated.View>
  );
}

/** Non-virtualized sortable list with fixed row height; drag via the handle on each row. */
export function ReorderableList<T>({
  items,
  keyOf,
  rowHeight,
  renderItem,
  onReorder,
  header,
  footer,
  contentStyle,
  handleColor = '#888',
  rowColor,
  scrollEnabled = true,
}: {
  items: T[];
  keyOf: (item: T) => string;
  rowHeight: number;
  renderItem: (item: T, index: number) => ReactNode;
  onReorder: (from: number, to: number) => void;
  header?: ReactNode;
  footer?: ReactNode;
  contentStyle?: StyleProp<ViewStyle>;
  handleColor?: string;
  /** Opaque row background, so a dragged row covers the ones it passes. */
  rowColor?: string;
  scrollEnabled?: boolean;
}) {
  const keys = items.map(keyOf);
  const positions = useSharedValue<Positions>(Object.fromEntries(keys.map((k, i) => [k, i])));

  useEffect(() => {
    positions.set(Object.fromEntries(keys.map((k, i) => [k, i])));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys.join('|')]);

  const onDrop = (id: string, to: number) => {
    const from = keys.indexOf(id);
    if (from >= 0 && from !== to) onReorder(from, to);
  };

  return (
    <ScrollView scrollEnabled={scrollEnabled} contentContainerStyle={contentStyle}>
      {header}
      <View style={{ height: items.length * rowHeight }}>
        {items.map((item, i) => (
          <Row
            key={keys[i]}
            id={keys[i]!}
            index={i}
            positions={positions}
            count={items.length}
            rowHeight={rowHeight}
            onDrop={onDrop}
            handleColor={handleColor}
            rowColor={rowColor}
          >
            {renderItem(item, i)}
          </Row>
        ))}
      </View>
      {footer}
    </ScrollView>
  );
}
