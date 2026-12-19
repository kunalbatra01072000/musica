import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { FadeInUp, FadeOutDown, LinearTransition } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useToast } from '../store/toast';
import { useTheme } from '../theme/ThemeProvider';
import { radius, space } from '../theme/tokens';
import { Glass, type IconName, Txt } from './primitives';

export function ToastHost() {
  const t = useToast((s) => s.toast);
  const hide = useToast((s) => s.hide);
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  if (!t) return null;
  return (
    <View
      pointerEvents="box-none"
      style={[
        StyleSheet.absoluteFill,
        { justifyContent: 'flex-start', paddingTop: insets.top + space.sm },
      ]}
    >
      <Animated.View
        key={t.id}
        entering={FadeInUp.springify().damping(18)}
        exiting={FadeOutDown.duration(160)}
        layout={LinearTransition}
        style={styles.wrap}
      >
        <Glass intensity={60} style={[styles.toast, { borderColor: colors.separator }]}>
          {t.icon && <Ionicons name={t.icon as IconName} size={18} color={colors.accent} />}
          <Txt variant="callout" style={{ flex: 1 }} numberOfLines={2}>
            {t.message}
          </Txt>
          {t.action && (
            <Pressable
              hitSlop={10}
              onPress={() => {
                t.action!.onPress();
                hide(t.id);
              }}
            >
              <Txt variant="callout" tone="accent" style={{ fontWeight: '700' }}>
                {t.action.label}
              </Txt>
            </Pressable>
          )}
          {t.progress !== undefined && (
            <View style={[styles.track, { backgroundColor: colors.fillStrong }]}>
              <View
                style={[
                  styles.fill,
                  { width: `${Math.round(t.progress * 100)}%`, backgroundColor: colors.accent },
                ]}
              />
            </View>
          )}
        </Glass>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginHorizontal: space.lg },
  toast: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingVertical: 14,
    borderRadius: radius.xl,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
  },
  track: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 3 },
  fill: { height: 3 },
});
