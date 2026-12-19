import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { FadeInDown, FadeOutDown, LinearTransition } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { create } from 'zustand';

import { usePlayer } from '../player/store';
import { useToast } from '../store/toast';
import { useTheme } from '../theme/ThemeProvider';
import { layout, radius, space } from '../theme/tokens';
import { Glass, type IconName, Txt } from './primitives';

/**
 * Like sheet hosts, toast hosts stack: only the most recently mounted one renders. Editor screens
 * are separate native modals on iOS, so they mount their own host to keep toasts visible.
 */
const useHosts = create<{ ids: number[] }>(() => ({ ids: [] }));
let hostSeq = 0;

/**
 * Toasts sit at the bottom, above the tab bar and mini player, so they never cover navigation.
 * Tap one to dismiss it; long-running work (imports, downloads) keeps going in the background.
 */
export function ToastHost({
  bottomOffset,
  aboveMiniPlayer = false,
}: {
  /** Defaults to just above the bottom safe area. */
  bottomOffset?: number;
  aboveMiniPlayer?: boolean;
}) {
  const [hostId] = useState(() => ++hostSeq);
  const isTop = useHosts((s) => s.ids.at(-1) === hostId);
  const t = useToast((s) => s.toast);
  const hide = useToast((s) => s.hide);
  const hasQueue = usePlayer((s) => s.queue.length > 0);
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();

  useEffect(() => {
    useHosts.setState((s) => ({ ids: [...s.ids, hostId] }));
    return () => useHosts.setState((s) => ({ ids: s.ids.filter((x) => x !== hostId) }));
  }, [hostId]);

  if (!t || !isTop) return null;
  const bottom =
    (bottomOffset ?? insets.bottom + space.sm) +
    (aboveMiniPlayer && hasQueue ? layout.miniPlayerHeight + space.sm : 0);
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
