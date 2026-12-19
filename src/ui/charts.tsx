import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming,
} from 'react-native-reanimated';

import { useTheme } from '../theme/ThemeProvider';
import { radius } from '../theme/tokens';
import { haptic, type IconName, Txt } from './primitives';

export function Segmented<K extends string>({
  options,
  value,
  onChange,
}: {
  options: { key: K; label: string; icon?: IconName }[];
  value: K;
  onChange: (k: K) => void;
}) {
  const { colors } = useTheme();
  return (
    <View style={[styles.segment, { backgroundColor: colors.fill }]}>
      {options.map((o) => {
        const active = value === o.key;
        return (
          <Pressable
            key={o.key}
            onPress={() => {
              haptic.tap();
              onChange(o.key);
            }}
            style={[styles.segItem, active && { backgroundColor: colors.elevated, shadowOpacity: 0.12 }]}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
          >
            {o.icon && (
              <Ionicons name={o.icon} size={16} color={active ? colors.text : colors.textSecondary} />
            )}
            <Txt variant="subhead" tone={active ? 'primary' : 'secondary'} style={{ fontWeight: '600' }}>
              {o.label}
            </Txt>
          </Pressable>
        );
      })}
    </View>
  );
}

function Bar({
  value,
  max,
  height,
  color,
  delay,
  highlight,
}: {
  value: number;
  max: number;
  height: number;
  color: string;
  delay: number;
  highlight?: boolean;
}) {
  const reduced = useReducedMotion();
  const h = useSharedValue(0);
  const target = max > 0 ? Math.max(value > 0 ? 3 : 0, (value / max) * height) : 0;
  useEffect(() => {
    h.set(reduced ? target : withDelay(delay, withTiming(target, { duration: 420 })));
  }, [target, delay, h, reduced]);
  const s = useAnimatedStyle(() => ({ height: h.get() }));
  return (
    <View style={{ flex: 1, height, justifyContent: 'flex-end' }}>
      <Animated.View
        style={[
          { borderRadius: 3, backgroundColor: color, opacity: highlight === false ? 0.45 : 1 },
          s,
        ]}
      />
    </View>
  );
}

/** Minimal animated bar chart (no chart library). Tapping a bar shows its label and value. */
export function BarChart({
  values,
  labels,
  format,
  height = 96,
  color,
  axis,
}: {
  values: number[];
  labels?: string[];
  format?: (v: number) => string;
  height?: number;
  color?: string;
  /** Labels under the first, middle and last bars. */
  axis?: [string, string, string];
}) {
  const { colors } = useTheme();
  const [picked, setPicked] = useState<number | null>(null);
  const max = Math.max(0, ...values);
  const gap = values.length > 40 ? 1 : values.length > 14 ? 2 : 4;
  return (
    <View>
      <View style={{ height: 20, justifyContent: 'center' }}>
        {picked !== null && (
          <Txt variant="subhead" tone="secondary" numberOfLines={1}>
            {labels?.[picked] ?? ''}
            {format ? ` · ${format(values[picked] ?? 0)}` : ''}
          </Txt>
        )}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap, height }}>
        {values.map((v, i) => (
          <Pressable
            key={i}
            style={{ flex: 1 }}
            onPress={() => setPicked(picked === i ? null : i)}
            accessibilityLabel={`${labels?.[i] ?? ''} ${format ? format(v) : v}`}
          >
            <Bar
              value={v}
              max={max}
              height={height}
              color={color ?? colors.accent}
              delay={Math.min(i, 30) * 12}
              highlight={picked === null ? undefined : picked === i}
            />
          </Pressable>
        ))}
      </View>
      {axis && (
        <View style={styles.axis}>
          {axis.map((a, i) => (
            <Txt key={i} variant="caption" tone="tertiary" style={{ letterSpacing: 0 }}>
              {a}
            </Txt>
          ))}
        </View>
      )}
    </View>
  );
}

/** Horizontal 100% stacked bar with a legend. */
export function ShareBar({ parts }: { parts: { label: string; share: number; color: string }[] }) {
  return (
    <View style={{ gap: 10 }}>
      <View style={styles.share}>
        {parts.map((p) => (
          <View key={p.label} style={{ flex: Math.max(0.02, p.share), backgroundColor: p.color }} />
        ))}
      </View>
      <View style={styles.legend}>
        {parts.map((p) => (
          <View key={p.label} style={styles.legendItem}>
            <View style={[styles.dot, { backgroundColor: p.color }]} />
            <Txt variant="subhead" numberOfLines={1}>
              {p.label}
            </Txt>
            <Txt variant="subhead" tone="tertiary">
              {Math.round(p.share * 100)}%
            </Txt>
          </View>
        ))}
      </View>
    </View>
  );
}

export const CHART_COLORS = ['#6B4EFF', '#E5484D', '#12A594', '#F76B15', '#3E63DD', '#D6409F', '#8E4EC6', '#2B9A66'];

const styles = StyleSheet.create({
  segment: { flexDirection: 'row', borderRadius: radius.lg, padding: 4 },
  segItem: {
    flex: 1,
    flexDirection: 'row',
    gap: 6,
    alignItems: 'center',
    justifyContent: 'center',
    height: 36,
    borderRadius: radius.md,
    shadowColor: '#000',
    shadowOpacity: 0,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
  },
  axis: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 },
  share: { flexDirection: 'row', height: 12, borderRadius: 6, overflow: 'hidden', gap: 2 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 6 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
});
