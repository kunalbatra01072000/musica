import { Ionicons } from '@expo/vector-icons';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import {
  BackHandler,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import {
  GestureDetector,
  GestureHandlerRootView,
  usePanGesture,
} from 'react-native-gesture-handler';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';
import { create } from 'zustand';

import { useTheme } from '../theme/ThemeProvider';
import { motion, radius, space, type as typeScale } from '../theme/tokens';
import { Artwork, Button, haptic, type IconName, Txt } from './primitives';

export interface SheetAction {
  label: string;
  icon: IconName;
  onPress: () => void;
  destructive?: boolean;
  selected?: boolean;
}

type SheetContent =
  | {
      kind: 'actions';
      title?: string;
      subtitle?: string;
      artwork?: string | null;
      seed?: string;
      actions: SheetAction[];
    }
  | {
      kind: 'prompt';
      title: string;
      placeholder?: string;
      initial?: string;
      confirm: string;
      onSubmit: (v: string) => void;
    }
  | {
      kind: 'confirm';
      title: string;
      message?: string;
      confirm: string;
      destructive?: boolean;
      onConfirm: () => void;
    }
  | { kind: 'custom'; render: (close: () => void) => ReactNode };

interface SheetState {
  content: SheetContent | null;
  open(c: SheetContent): void;
  close(): void;
}

export const useSheet = create<SheetState>((set) => ({
  content: null,
  open: (content) => set({ content }),
  close: () => set({ content: null }),
}));

export const showActions = (c: Omit<Extract<SheetContent, { kind: 'actions' }>, 'kind'>) => {
  haptic.impact();
  useSheet.getState().open({ kind: 'actions', ...c });
};
export const showPrompt = (c: Omit<Extract<SheetContent, { kind: 'prompt' }>, 'kind'>) =>
  useSheet.getState().open({ kind: 'prompt', ...c });
export const confirm = (c: Omit<Extract<SheetContent, { kind: 'confirm' }>, 'kind'>) =>
  useSheet.getState().open({ kind: 'confirm', ...c });
export const showCustomSheet = (render: (close: () => void) => ReactNode) =>
  useSheet.getState().open({ kind: 'custom', render });

/**
 * Sheet hosts stack: the most recently mounted host renders. Modal screens mount their own host
 * so the sheet is presented from the topmost native view controller (iOS can't stack otherwise).
 */
const useHosts = create<{ ids: number[] }>(() => ({ ids: [] }));
let hostSeq = 0;
const isTopHost = (id: number) => useHosts.getState().ids.at(-1) === id;

/** Single global bottom sheet with spring entrance and drag-to-dismiss. */
export function SheetHost() {
  const [hostId] = useState(() => ++hostSeq);
  const [visible, setVisible] = useState<SheetContent | null>(null);
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const y = useSharedValue(height);
  const backdrop = useSharedValue(0);
  const pending = useRef<(() => void) | null>(null);
  const afterDismiss = useRef<(() => void) | null>(null);
  // iOS: keeps the (hidden) Modal mounted until it reports onDismiss.
  const [lingering, setLingering] = useState(false);
  const showing = useRef(false);
  useEffect(() => {
    showing.current = visible !== null;
  }, [visible]);

  useEffect(() => {
    useHosts.setState((s) => ({ ids: [...s.ids, hostId] }));
    return () => {
      useHosts.setState((s) => ({ ids: s.ids.filter((x) => x !== hostId) }));
      // A sheet left open by a screen that's closing must not be picked up by another host.
      if (showing.current) useSheet.getState().close();
    };
  }, [hostId]);

  const runAfterDismiss = useCallback(() => {
    setLingering(false);
    const fn = afterDismiss.current;
    afterDismiss.current = null;
    fn?.();
  }, []);

  const finishClose = useCallback(() => {
    setVisible(null);
    const fn = pending.current;
    pending.current = null;
    if (!fn) return;
    if (Platform.OS !== 'ios') return fn();
    // iOS can't present pickers, alerts or share sheets while this modal is still dismissing:
    // run the action from onDismiss (with a fallback in case it never fires).
    afterDismiss.current = fn;
    setLingering(true);
    setTimeout(runAfterDismiss, 800);
  }, [runAfterDismiss]);

  // Drive open/close animations from store changes (outside of render/effects).
  useEffect(
    () =>
      useSheet.subscribe((s, prev) => {
        if (s.content === prev.content) return;
        if (s.content) {
          if (!isTopHost(hostId)) return;
          setVisible(s.content);
          y.set(height);
          y.set(withSpring(0, motion.softSpring));
          backdrop.set(withTiming(1, { duration: motion.base }));
        } else {
          backdrop.set(withTiming(0, { duration: motion.fast }));
          y.set(
            withTiming(height, { duration: motion.base }, (done) => {
              if (done) scheduleOnRN(finishClose);
            }),
          );
        }
      }),
    [y, backdrop, height, finishClose, hostId],
  );

  const close = useCallback((after?: () => void) => {
    pending.current = after ?? null;
    useSheet.getState().close();
  }, []);

  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      close();
      return true;
    });
    return () => sub.remove();
  }, [visible, close]);

  const dismiss = () => close();
  const pan = usePanGesture({
    activeOffsetY: 8,
    onUpdate: (e) => {
      y.set(Math.max(0, e.translationY));
    },
    onDeactivate: (e) => {
      if (e.translationY > 120 || e.velocityY > 900) scheduleOnRN(dismiss);
      else y.set(withSpring(0, motion.spring));
    },
  });

  const panelStyle = useAnimatedStyle(() => ({ transform: [{ translateY: y.get() }] }));
  const backdropStyle = useAnimatedStyle(() => ({ opacity: backdrop.get() }));

  if (!visible && !lingering) return null;

  return (
    <Modal
      transparent
      visible={!!visible}
      onDismiss={runAfterDismiss}
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={() => close()}
    >
      {/* Modals are separate native windows on Android: gestures need their own root. */}
      {visible && (
        <GestureHandlerRootView style={{ flex: 1 }}>
          <Animated.View
            style={[StyleSheet.absoluteFill, { backgroundColor: colors.overlay }, backdropStyle]}
          >
            <Pressable
              style={StyleSheet.absoluteFill}
              onPress={() => close()}
              accessibilityLabel="Close"
            />
          </Animated.View>
          <KeyboardAvoidingView
            // Edge-to-edge Android doesn't resize the sheet's window for the keyboard either.
            behavior="padding"
            style={styles.anchor}
            pointerEvents="box-none"
          >
            <Animated.View
              style={[
                styles.panel,
                {
                  backgroundColor: colors.elevated,
                  paddingBottom: insets.bottom + space.md,
                  maxHeight: height * 0.85,
                },
                panelStyle,
              ]}
            >
              <GestureDetector gesture={pan}>
                <View style={styles.grabArea}>
                  <View style={[styles.grabber, { backgroundColor: colors.fillStrong }]} />
                </View>
              </GestureDetector>
              <SheetBody content={visible} close={close} />
            </Animated.View>
          </KeyboardAvoidingView>
        </GestureHandlerRootView>
      )}
    </Modal>
  );
}

function SheetBody({
  content,
  close,
}: {
  content: SheetContent;
  close: (after?: () => void) => void;
}) {
  const { colors } = useTheme();
  const [text, setText] = useState(content.kind === 'prompt' ? (content.initial ?? '') : '');

  switch (content.kind) {
    case 'actions':
      return (
        <ScrollView bounces={false} contentContainerStyle={{ paddingHorizontal: space.lg }}>
          {(content.title || content.subtitle) && (
            <View style={styles.header}>
              {content.artwork !== undefined && (
                <Artwork uri={content.artwork} size={48} seed={content.seed ?? content.title} />
              )}
              <View style={{ flex: 1 }}>
                {content.title && (
                  <Txt variant="headline" numberOfLines={1}>
                    {content.title}
                  </Txt>
                )}
                {content.subtitle && (
                  <Txt
                    variant="subhead"
                    tone="secondary"
                    numberOfLines={content.artwork !== undefined ? 1 : 6}
                  >
                    {content.subtitle}
                  </Txt>
                )}
              </View>
            </View>
          )}
          {content.actions.map((a) => (
            <Pressable
              key={a.label}
              onPress={() => {
                haptic.tap();
                close(a.onPress);
              }}
              style={({ pressed }) => [styles.action, pressed && { backgroundColor: colors.fill }]}
              accessibilityRole="button"
            >
              <Ionicons
                name={a.icon}
                size={21}
                color={a.destructive ? colors.danger : colors.text}
                style={{ width: 26 }}
              />
              <Txt variant="body" tone={a.destructive ? 'danger' : 'primary'} style={{ flex: 1 }}>
                {a.label}
              </Txt>
              {a.selected && <Ionicons name="checkmark" size={20} color={colors.accent} />}
            </Pressable>
          ))}
        </ScrollView>
      );
    case 'prompt':
      return (
        <View style={{ paddingHorizontal: space.xl, gap: space.lg }}>
          <Txt variant="headline">{content.title}</Txt>
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder={content.placeholder}
            placeholderTextColor={colors.textTertiary}
            autoFocus
            selectTextOnFocus
            returnKeyType="done"
            onSubmitEditing={() => text.trim() && close(() => content.onSubmit(text.trim()))}
            style={[
              typeScale.body,
              styles.input,
              { color: colors.text, backgroundColor: colors.fill },
            ]}
          />
          <Button
            title={content.confirm}
            disabled={!text.trim()}
            onPress={() => close(() => content.onSubmit(text.trim()))}
          />
        </View>
      );
    case 'confirm':
      return (
        <View style={{ paddingHorizontal: space.xl, gap: space.md }}>
          <Txt variant="headline">{content.title}</Txt>
          {content.message && (
            <Txt variant="callout" tone="secondary">
              {content.message}
            </Txt>
          )}
          <Button
            title={content.confirm}
            kind={content.destructive ? 'danger' : 'primary'}
            onPress={() => close(content.onConfirm)}
            style={{ marginTop: space.sm }}
          />
          <Button title="Cancel" kind="ghost" onPress={() => close()} />
        </View>
      );
    case 'custom':
      return <>{content.render(() => close())}</>;
  }
}

const styles = StyleSheet.create({
  anchor: { flex: 1, justifyContent: 'flex-end' },
  panel: { borderTopLeftRadius: radius.xxl, borderTopRightRadius: radius.xxl, overflow: 'hidden' },
  grabArea: { alignItems: 'center', paddingVertical: 10 },
  grabber: { width: 38, height: 5, borderRadius: 3 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.sm,
    paddingBottom: space.md,
  },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.sm,
    height: 52,
    borderRadius: radius.lg,
  },
  input: { height: 50, borderRadius: radius.lg, paddingHorizontal: space.lg },
});
