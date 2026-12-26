import { Ionicons } from '@expo/vector-icons';
import { useEffect } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';

import { useTheme } from '../theme/ThemeProvider';
import { radius, space } from '../theme/tokens';
import { Txt } from './primitives';
import { dismissTip, loadTips, type TipId, TIPS, tipVisible, useTips } from './tips';

/** A one-time hint card; gone for good once dismissed. */
export function Tip({
  id,
  style,
  onDark,
}: {
  id: TipId;
  style?: StyleProp<ViewStyle>;
  onDark?: boolean;
}) {
  const { colors } = useTheme();
  const show = useTips((s) => tipVisible(s, id));
  useEffect(() => {
    void loadTips();
  }, []);
  if (!show) return null;
  const tip = TIPS[id];
  const fg = onDark ? '#fff' : colors.text;
  const sub = onDark ? 'rgba(255,255,255,0.75)' : colors.textSecondary;
  return (
    <Animated.View
      entering={FadeIn.duration(200)}
      exiting={FadeOut.duration(150)}
      style={[
        styles.card,
        { backgroundColor: onDark ? 'rgba(255,255,255,0.14)' : colors.accentSoft },
        style,
      ]}
      accessibilityRole="summary"
    >
      <Ionicons name={tip.icon} size={20} color={onDark ? '#fff' : colors.accent} />
      <View style={{ flex: 1, gap: 2 }}>
        <Txt variant="callout" style={{ fontWeight: '700', color: fg }}>
          {tip.title}
        </Txt>
        <Txt variant="subhead" style={{ color: sub }}>
          {tip.text}
        </Txt>
      </View>
      <Pressable
        onPress={() => dismissTip(id)}
        hitSlop={12}
        accessibilityRole="button"
        accessibilityLabel="Got it, hide this tip"
      >
        <Ionicons name="close" size={20} color={sub} />
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.md,
    padding: space.md,
    borderRadius: radius.lg,
  },
});
