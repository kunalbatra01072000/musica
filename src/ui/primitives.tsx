import { Ionicons } from '@expo/vector-icons';
import { BlurView } from 'expo-blur';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import {
  type ComponentProps,
  memo,
  type PropsWithChildren,
  type ReactNode,
  useEffect,
} from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  type PressableProps,
  StyleSheet,
  Text,
  type TextProps,
  type TextStyle,
  View,
  type ViewProps,
  type ViewStyle,
  type StyleProp,
} from 'react-native';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';

import { absUri } from '../lib/paths';
import { BUTTON_HEIGHT, splitButtonStyle } from './buttonLayout';
import { useTheme } from '../theme/ThemeProvider';
import {
  buttonColors,
  type ButtonKind,
  motion,
  radius,
  space,
  type as typeScale,
  type TypeVariant,
} from '../theme/tokens';

export type IconName = ComponentProps<typeof Ionicons>['name'];

// ---------- Glass ----------

/**
 * Frosted surface. iOS uses a real blur; Android's BlurView needs a BlurTargetView wrapping the
 * content behind it, so Android gets a near-opaque themed surface instead (readable everywhere).
 */
export function Glass({
  children,
  style,
  intensity = 80,
  ...rest
}: PropsWithChildren<
  { style?: StyleProp<ViewStyle>; intensity?: number } & Omit<ViewProps, 'style'>
>) {
  const { isDark } = useTheme();
  if (Platform.OS === 'ios') {
    return (
      <BlurView intensity={intensity} tint={isDark ? 'dark' : 'light'} style={style} {...rest}>
        {children}
      </BlurView>
    );
  }
  return (
    <View
      style={[
        { backgroundColor: isDark ? 'rgba(30,30,38,0.97)' : 'rgba(255,255,255,0.97)' },
        style,
      ]}
      {...rest}
    >
      {children}
    </View>
  );
}

// ---------- Text ----------

type Tone = 'primary' | 'secondary' | 'tertiary' | 'accent' | 'danger' | 'onAccent' | 'white';

export function Txt({
  variant = 'body',
  tone = 'primary',
  style,
  ...rest
}: TextProps & { variant?: TypeVariant; tone?: Tone; style?: StyleProp<TextStyle> }) {
  const { colors } = useTheme();
  const color = {
    primary: colors.text,
    secondary: colors.textSecondary,
    tertiary: colors.textTertiary,
    accent: colors.accent,
    danger: colors.danger,
    onAccent: colors.onAccent,
    white: '#FFFFFF',
  }[tone];
  return <Text {...rest} style={[typeScale[variant], { color }, style]} />;
}

// ---------- Pressables ----------

export const haptic = {
  tap: () => void Haptics.selectionAsync().catch(() => {}),
  impact: () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {}),
  success: () =>
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {}),
  warning: () =>
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {}),
};

export function PressableScale({
  children,
  style,
  outerStyle,
  scaleTo = 0.96,
  hapticOnPress,
  onPress,
  ...rest
}: PropsWithChildren<
  Omit<PressableProps, 'style'> & {
    style?: StyleProp<ViewStyle>;
    /** Layout in the parent (flex, margins, alignSelf); `style` styles the scaled inner view. */
    outerStyle?: StyleProp<ViewStyle>;
    scaleTo?: number;
    hapticOnPress?: boolean;
  }
>) {
  const scale = useSharedValue(1);
  const reduced = useReducedMotion();
  const anim = useAnimatedStyle(() => ({ transform: [{ scale: scale.get() }] }));
  return (
    <Pressable
      {...rest}
      style={outerStyle}
      onPress={(e) => {
        if (hapticOnPress) haptic.tap();
        onPress?.(e);
      }}
      onPressIn={(e) => {
        if (!reduced) scale.set(withSpring(scaleTo, motion.spring));
        rest.onPressIn?.(e);
      }}
      onPressOut={(e) => {
        scale.set(withSpring(1, motion.spring));
        rest.onPressOut?.(e);
      }}
    >
      <Animated.View style={[style, anim]}>{children}</Animated.View>
    </Pressable>
  );
}

export function IconButton({
  name,
  size = 22,
  color,
  onPress,
  onLongPress,
  label,
  hint,
  style,
  filled,
  disabled,
}: {
  name: IconName;
  size?: number;
  color?: string;
  onPress?: () => void;
  onLongPress?: () => void;
  label: string;
  hint?: string;
  style?: StyleProp<ViewStyle>;
  filled?: boolean;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      scaleTo={0.88}
      hapticOnPress
      style={[
        styles.iconBtn,
        { width: size + 18, height: size + 18 },
        filled && { backgroundColor: colors.fill },
        disabled && { opacity: 0.35 },
        style,
      ]}
    >
      <Ionicons name={name} size={size} color={color ?? colors.text} />
    </PressableScale>
  );
}

export function Button({
  title,
  icon,
  onPress,
  kind = 'primary',
  loading,
  style,
  disabled,
  onDark,
}: {
  title: string;
  icon?: IconName;
  onPress?: () => void;
  kind?: ButtonKind;
  loading?: boolean;
  style?: StyleProp<ViewStyle>;
  disabled?: boolean;
  onDark?: boolean;
}) {
  const { colors } = useTheme();
  const { bg, fg } = buttonColors(kind, colors, onDark);
  const { outer, inner } = splitButtonStyle(style);
  return (
    <PressableScale
      onPress={onPress}
      disabled={disabled || loading}
      hapticOnPress
      accessibilityRole="button"
      accessibilityLabel={title}
      outerStyle={outer}
      style={[styles.button, { backgroundColor: bg, opacity: disabled ? 0.45 : 1 }, inner]}
    >
      {loading ? (
        <ActivityIndicator color={fg} />
      ) : (
        <>
          {icon && <Ionicons name={icon} size={18} color={fg} />}
          <Text style={[typeScale.callout, { color: fg, fontWeight: '600' }]}>{title}</Text>
        </>
      )}
    </PressableScale>
  );
}

// ---------- Artwork ----------

const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 11);
const FALLBACK: [string, string][] = [
  ['#5B5BD6', '#9E8CFC'],
  ['#E5484D', '#FF977D'],
  ['#12A594', '#70E1C8'],
  ['#D6409F', '#F3A6CF'],
  ['#3E63DD', '#8DA4EF'],
  ['#F76B15', '#FFC182'],
  ['#8E4EC6', '#D19DFF'],
  ['#2B9A66', '#8EDDB3'],
];

export const fallbackGradient = (seed: string) => FALLBACK[hash(seed) % FALLBACK.length]!;

export const Artwork = memo(function Artwork({
  uri,
  size,
  seed = '',
  rounded = radius.md,
  style,
  icon = 'musical-note',
  transition = 180,
}: {
  uri?: string | null;
  size: number | '100%';
  seed?: string;
  rounded?: number;
  style?: StyleProp<ViewStyle>;
  icon?: IconName;
  transition?: number;
}) {
  const dim =
    size === '100%' ? { width: '100%' as const, aspectRatio: 1 } : { width: size, height: size };
  const [a, b] = fallbackGradient(seed);
  return (
    <View style={[{ borderRadius: rounded, overflow: 'hidden' }, dim, style]}>
      {uri ? (
        <Image
          source={{ uri: absUri(uri) }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          transition={transition}
          recyclingKey={uri}
          cachePolicy="memory-disk"
        />
      ) : (
        <LinearGradient
          colors={[a, b]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={[StyleSheet.absoluteFill, styles.center]}
        >
          <Ionicons
            name={icon}
            size={typeof size === 'number' ? Math.max(14, size * 0.36) : 64}
            color="rgba(255,255,255,0.85)"
          />
        </LinearGradient>
      )}
    </View>
  );
});

/** 2×2 cover mosaic (or single cover / gradient fallback). */
export function Mosaic({
  covers,
  size,
  seed,
  colors: grad,
  icon = 'musical-notes',
  rounded = radius.lg,
  style,
}: {
  covers: string[];
  size: number | '100%';
  seed: string;
  colors?: [string, string];
  icon?: IconName;
  rounded?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const dim =
    size === '100%' ? { width: '100%' as const, aspectRatio: 1 } : { width: size, height: size };
  if (covers.length >= 4) {
    return (
      <View
        style={[
          { borderRadius: rounded, overflow: 'hidden', flexDirection: 'row', flexWrap: 'wrap' },
          dim,
          style,
        ]}
      >
        {covers.slice(0, 4).map((c) => (
          <Image
            key={c}
            source={{ uri: absUri(c) }}
            style={{ width: '50%', height: '50%' }}
            contentFit="cover"
          />
        ))}
      </View>
    );
  }
  if (covers.length && !grad)
    return <Artwork uri={covers[0]} size={size} rounded={rounded} style={style} />;
  const [a, b] = grad ?? fallbackGradient(seed);
  return (
    <View style={[{ borderRadius: rounded, overflow: 'hidden' }, dim, style]}>
      <LinearGradient
        colors={[a, b]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={[StyleSheet.absoluteFill, styles.center]}
      >
        <Ionicons
          name={icon}
          size={typeof size === 'number' ? size * 0.34 : 56}
          color="rgba(255,255,255,0.92)"
        />
      </LinearGradient>
    </View>
  );
}

// ---------- Playing indicator ----------

function Bar({ delay, color, active }: { delay: number; color: string; active: boolean }) {
  const h = useSharedValue(0.35);
  const reduced = useReducedMotion();
  useEffect(() => {
    if (active && !reduced) {
      h.set(
        withRepeat(
          withSequence(
            withTiming(1, { duration: 320 + delay }),
            withTiming(0.25, { duration: 280 + delay }),
          ),
          -1,
          true,
        ),
      );
    } else h.set(withTiming(0.35, { duration: 200 }));
  }, [active, delay, h, reduced]);
  const s = useAnimatedStyle(() => ({ height: `${h.get() * 100}%` }));
  return <Animated.View style={[{ width: 3, borderRadius: 2, backgroundColor: color }, s]} />;
}

export function PlayingBars({
  active,
  color,
  size = 14,
}: {
  active: boolean;
  color?: string;
  size?: number;
}) {
  const { colors } = useTheme();
  const c = color ?? colors.accent;
  return (
    <View
      style={{
        height: size,
        width: size + 2,
        flexDirection: 'row',
        alignItems: 'flex-end',
        gap: 2,
      }}
    >
      <Bar delay={0} color={c} active={active} />
      <Bar delay={90} color={c} active={active} />
      <Bar delay={40} color={c} active={active} />
    </View>
  );
}

// ---------- States ----------

export function EmptyState({
  icon,
  title,
  message,
  action,
  style,
}: {
  icon: IconName;
  title: string;
  /** A line under the title: why it's empty, or what to do. */
  message?: string;
  action?: { label: string; icon?: IconName; onPress: () => void };
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useTheme();
  return (
    <View style={[styles.empty, style]}>
      <View style={[styles.emptyIcon, { backgroundColor: colors.accentSoft }]}>
        <Ionicons name={icon} size={30} color={colors.accent} />
      </View>
      <Txt variant="headline" style={{ textAlign: 'center' }}>
        {title}
      </Txt>
      {!!message && (
        <Txt variant="subhead" tone="secondary" style={{ textAlign: 'center' }}>
          {message}
        </Txt>
      )}
      {action && (
        <Button
          title={action.label}
          icon={action.icon}
          onPress={action.onPress}
          style={{ marginTop: space.sm }}
        />
      )}
    </View>
  );
}

export function Skeleton({
  width,
  height,
  rounded = radius.sm,
  style,
}: {
  width: number | `${number}%`;
  height: number;
  rounded?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useTheme();
  const o = useSharedValue(0.5);
  useEffect(() => {
    o.set(withRepeat(withTiming(1, { duration: 800 }), -1, true));
  }, [o]);
  const s = useAnimatedStyle(() => ({ opacity: o.get() }));
  return (
    <Animated.View
      style={[
        { width, height, borderRadius: rounded, backgroundColor: colors.fillStrong },
        s,
        style,
      ]}
    />
  );
}

export function RowSkeletons({ count = 8 }: { count?: number }) {
  return (
    <View style={{ paddingHorizontal: space.xl, gap: space.lg, paddingTop: space.md }}>
      {Array.from({ length: count }, (_, i) => (
        <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
          <Skeleton width={48} height={48} rounded={radius.md} />
          <View style={{ flex: 1, gap: 6 }}>
            <Skeleton width="60%" height={12} />
            <Skeleton width="35%" height={10} />
          </View>
        </View>
      ))}
    </View>
  );
}

export function SectionHeader({
  title,
  action,
}: {
  title: string;
  action?: { label: string; onPress: () => void };
}) {
  return (
    <View style={styles.section}>
      <Txt variant="title">{title}</Txt>
      {action && (
        <Pressable onPress={action.onPress} hitSlop={10} accessibilityRole="button">
          <Txt variant="callout" tone="accent">
            {action.label}
          </Txt>
        </Pressable>
      )}
    </View>
  );
}

export function Chip({
  label,
  active,
  onPress,
  icon,
}: {
  label: string;
  active?: boolean;
  onPress?: () => void;
  icon?: IconName;
}) {
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={onPress}
      hapticOnPress
      style={[styles.chip, { backgroundColor: active ? colors.text : colors.fill }]}
      accessibilityRole="button"
      accessibilityState={{ selected: !!active }}
    >
      {icon && <Ionicons name={icon} size={14} color={active ? colors.bg : colors.text} />}
      <Text
        style={[typeScale.subhead, { color: active ? colors.bg : colors.text, fontWeight: '600' }]}
      >
        {label}
      </Text>
    </PressableScale>
  );
}

export function Divider({ inset = 0 }: { inset?: number }) {
  const { colors } = useTheme();
  return (
    <View
      style={{
        height: StyleSheet.hairlineWidth,
        backgroundColor: colors.separator,
        marginLeft: inset,
      }}
    />
  );
}

export function Card({ children, style }: PropsWithChildren<{ style?: StyleProp<ViewStyle> }>) {
  const { colors } = useTheme();
  return (
    <View
      style={[
        { backgroundColor: colors.surface, borderRadius: radius.xl, overflow: 'hidden' },
        style,
      ]}
    >
      {children}
    </View>
  );
}

export function Spacer({ h = 0, w = 0 }: { h?: number; w?: number }): ReactNode {
  return <View style={{ height: h, width: w }} />;
}

export const fmtTime = (s: number) => {
  if (!Number.isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${sec.toString().padStart(2, '0')}`;
};

export const fmtDuration = (s: number) => {
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return h ? `${h} hr ${m} min` : `${m} min`;
};

export const plural = (n: number, word: string) =>
  `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

const styles = StyleSheet.create({
  iconBtn: { alignItems: 'center', justifyContent: 'center', borderRadius: radius.full },
  button: {
    height: BUTTON_HEIGHT,
    paddingHorizontal: space.xl,
    borderRadius: radius.full,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.sm,
  },
  center: { alignItems: 'center', justifyContent: 'center' },
  empty: { alignItems: 'center', justifyContent: 'center', gap: space.md, padding: space.xxxl },
  emptyIcon: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space.xs,
  },
  section: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    paddingHorizontal: space.xl,
    marginTop: space.xxl,
    marginBottom: space.md,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    height: 34,
    borderRadius: radius.full,
  },
});
