import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { FadeInDown, FadeOutDown, LinearTransition } from 'react-native-reanimated';

import { usePlayer } from '../player/store';
import { useToast } from '../store/toast';
import { useTheme } from '../theme/ThemeProvider';
import { layout, radius, space } from '../theme/tokens';
import { Glass, type IconName, Txt } from './primitives';

/**
 * Toasts sit at the bottom, above the tab bar and mini player, so they never cover navigation.
 * Tap one to dismiss it; long-running work (imports, downloads) keeps going in the background.
 */
export function ToastHost({
  bottomOffset,
  aboveMiniPlayer,
}: {
  bottomOffset: number;
  aboveMiniPlayer: boolean;
}) {
  const t = useToast((s) => s.toast);
  const hide = useToast((s) => s.hide);
  const hasQueue = usePlayer((s) => s.queue.length > 0);
  const { colors } = useTheme();
  if (!t) return null;
  const bottom =
    bottomOffset + (aboveMiniPlayer && hasQueue ? layout.miniPlayerHeight + space.sm : 0);
  return (
    <View
      pointerEvents="box-none"
      style={[StyleSheet.absoluteFill, { justifyContent: 'flex-end', paddingBottom: bottom }]}
    >
      <Animated.View
        key={t.id}
        entering={FadeInDown.springify().damping(18)}
        exiting={FadeOutDown.duration(160)}
        layout={LinearTransition}
        style={styles.wrap}
      >
        <Pressable
          onPress={() => hide(t.id)}
          accessibilityRole="button"
          accessibilityHint="Dismisses this message"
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
        </Pressable>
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
