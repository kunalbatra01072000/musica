import { Ionicons } from '@expo/vector-icons';
import { type ReactNode, useEffect, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  KeyboardAvoidingView,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import Animated, {
  FadeInDown,
  FadeOutDown,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import { useTheme } from '../../theme/ThemeProvider';
import { layout, radius, space } from '../../theme/tokens';
import { useChrome } from '../../ui/chrome';
import { Artwork, Button, Glass, Txt } from '../../ui/primitives';
import {
  acceptVoiceDownload,
  choose,
  closeVoice,
  confirmVoice,
  holdVoice,
  runText,
  startTyping,
  toggleVoice,
  VOICE_MODEL_MB,
} from '../controller';
import { useVoice } from '../store';

export const MIC_SIZE = layout.micSize;

/**
 * The voice assistant: a mic button floating above the tab bar, and the card above it that shows
 * what was heard and what musica did.
 */
export function VoiceAssistant({ bottom }: { bottom: number }) {
  return (
    <KeyboardAvoidingView
      pointerEvents="box-none"
      // Android draws edge to edge, so the window doesn't shrink for the keyboard either.
      behavior="padding"
      style={StyleSheet.absoluteFill}
    >
      {/* Its own view: the avoiding view sets its padding itself. */}
      <View pointerEvents="box-none" style={[styles.host, { paddingBottom: bottom }]}>
        <VoiceCard />
        <MicButton />
      </View>
    </KeyboardAvoidingView>
  );
}

function MicButton() {
  const { colors } = useTheme();
  const phase = useVoice((s) => s.phase);
  const level = useVoice((s) => s.level);
  const reduce = useReducedMotion();
  const ring = useSharedValue(0);
  const listening = phase === 'listening';
  // Steps aside while a list scrolls down, unless the card is up.
  const hidden = useChrome((s) => s.micHidden) && phase === 'idle';
  const away = useSharedValue(0);
  useEffect(() => {
    away.set(withTiming(hidden ? 1 : 0, { duration: reduce ? 0 : 180 }));
  }, [away, hidden, reduce]);
  const awayStyle = useAnimatedStyle(() => ({
    opacity: 1 - away.get(),
    transform: [{ translateX: away.get() * (MIC_SIZE + layout.gutter) }],
  }));
  useEffect(() => {
    ring.set(withTiming(listening && !reduce ? level : 0, { duration: 120 }));
  }, [ring, level, listening, reduce]);
  const ringStyle = useAnimatedStyle(() => ({
    transform: [{ scale: 1 + ring.get() * 0.7 }],
    opacity: 0.25 + ring.get() * 0.35,
  }));
  return (
    <Animated.View
      style={[styles.micWrap, awayStyle]}
      pointerEvents={hidden ? 'none' : 'auto'}
      accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}
    >
      {listening && (
        <Animated.View
          pointerEvents="none"
          style={[styles.ring, { backgroundColor: colors.accent }, ringStyle]}
        />
      )}
      <Pressable
        onPress={() => void toggleVoice()}
        onLongPress={startTyping}
        accessibilityRole="button"
        accessibilityLabel={listening ? 'Stop listening' : 'Voice assistant'}
        accessibilityHint={
          listening
            ? undefined
            : 'Say what to play, like “play Kesariya”. Long press to type instead'
        }
        style={({ pressed }) => [
          styles.mic,
          {
            backgroundColor: listening ? colors.accent : colors.elevated,
            borderColor: colors.separator,
            transform: [{ scale: pressed ? 0.94 : 1 }],
          },
        ]}
      >
        {phase === 'thinking' ? (
          <ActivityIndicator color={colors.accent} />
        ) : (
          <Ionicons
            name={listening ? 'mic' : 'mic-outline'}
            size={24}
            color={listening ? colors.onAccent : colors.accent}
          />
        )}
      </Pressable>
    </Animated.View>
  );
}

function VoiceCard() {
  const { colors } = useTheme();
  const s = useVoice();
  const typing = s.phase === 'typing';
  const [text, setText] = useState('');

  const announcement =
    s.phase === 'result'
      ? [s.result?.title, s.result?.subtitle].filter(Boolean).join(', ')
      : s.phase === 'error'
        ? s.error
        : null;
  useEffect(() => {
    if (announcement) AccessibilityInfo.announceForAccessibility(announcement);
  }, [announcement]);

  if (s.phase === 'idle') return null;

  const submit = () => {
    const t = text.trim();
    setText('');
    if (t) void runText(t);
    else closeVoice();
  };
  const close = () => {
    setText('');
    closeVoice();
  };

  let body: ReactNode = null;
  if (typing) {
    body = (
      <TextInput
        autoFocus
        value={text}
        onChangeText={setText}
        onSubmitEditing={submit}
        returnKeyType="go"
        placeholder="Type a command, like “play Kesariya”"
        placeholderTextColor={colors.textTertiary}
        style={[styles.input, { color: colors.text, backgroundColor: colors.fill }]}
        accessibilityLabel="Voice command"
      />
    );
  } else
    switch (s.phase) {
      case 'listening':
        body = (
          <>
            <Txt variant="caption" tone="secondary">
              Listening…
            </Txt>
            <Txt variant="headline" numberOfLines={3}>
              {s.transcript || 'Say what to play'}
            </Txt>
          </>
        );
        break;
      case 'thinking':
        body = (
          <Txt variant="headline" numberOfLines={3}>
            “{s.transcript}”
          </Txt>
        );
        break;
      case 'result':
        body = s.result && (
          <View style={styles.row}>
            {s.result.artwork ? (
              <Artwork uri={s.result.artwork} size={48} seed={s.result.title} />
            ) : (
              <View style={[styles.iconBox, { backgroundColor: colors.accentSoft }]}>
                <Ionicons name={s.result.icon} size={22} color={colors.accent} />
              </View>
            )}
            <View style={{ flex: 1 }}>
              <Txt variant="headline" numberOfLines={2}>
                {s.result.title}
              </Txt>
              {!!s.result.subtitle && (
                <Txt variant="caption" tone="secondary" numberOfLines={3}>
                  {s.result.subtitle}
                </Txt>
              )}
            </View>
            {s.result.action && (
              <Pressable
                hitSlop={10}
                accessibilityRole="button"
                onPress={() => {
                  s.result?.action?.run();
                  closeVoice();
                }}
              >
                <Txt variant="callout" tone="accent" style={{ fontWeight: '700' }}>
                  {s.result.action.label}
                </Txt>
              </Pressable>
            )}
            {s.result.undo && (
              <Pressable
                hitSlop={10}
                accessibilityRole="button"
                onPress={() => {
                  s.result?.undo?.();
                  closeVoice();
                }}
              >
                <Txt variant="callout" tone="accent" style={{ fontWeight: '700' }}>
                  Undo
                </Txt>
              </Pressable>
            )}
          </View>
        );
        break;
      case 'choose':
        body = (
          <>
            <Txt variant="caption" tone="secondary">
              {s.prompt}
            </Txt>
            {s.options.map((o, i) => (
              <Pressable
                key={i}
                accessibilityRole="button"
                onPress={() => void choose(o.run)}
                style={({ pressed }) => [
                  styles.option,
                  { backgroundColor: pressed ? colors.fillStrong : colors.fill },
                ]}
              >
                <Ionicons name={o.icon} size={18} color={colors.accent} />
                <View style={{ flex: 1 }}>
                  <Txt variant="callout" numberOfLines={1}>
                    {o.title}
                  </Txt>
                  {!!o.subtitle && (
                    <Txt variant="caption" tone="secondary" numberOfLines={1}>
                      {o.subtitle}
                    </Txt>
                  )}
                </View>
              </Pressable>
            ))}
            <Txt variant="caption" tone="tertiary">
              Tap one, or tap the mic and say “the second one”
            </Txt>
          </>
        );
        break;
      case 'confirm':
        body = s.confirm && (
          <>
            <View style={styles.row}>
              <View style={[styles.iconBox, { backgroundColor: colors.accentSoft }]}>
                <Ionicons
                  name={s.confirm.icon}
                  size={22}
                  color={s.confirm.destructive ? colors.danger : colors.accent}
                />
              </View>
              <Txt variant="headline" style={{ flex: 1 }} numberOfLines={3}>
                {s.confirm.title}
              </Txt>
            </View>
            {!!s.confirm.message && (
              <Txt variant="callout" tone="secondary">
                {s.confirm.message}
              </Txt>
            )}
            <View style={styles.row}>
              <View style={styles.grow}>
                <Button title="Cancel" kind="secondary" onPress={close} />
              </View>
              <View style={styles.grow}>
                <Button
                  title={s.confirm.label}
                  kind={s.confirm.destructive ? 'danger' : 'primary'}
                  onPress={() => void confirmVoice()}
                />
              </View>
            </View>
          </>
        );
        break;
      case 'error':
        body = (
          <View style={styles.row}>
            <Ionicons name="alert-circle" size={22} color={colors.danger} />
            <Txt variant="callout" style={{ flex: 1 }}>
              {s.error}
            </Txt>
          </View>
        );
        break;
      case 'offer':
        body = (
          <>
            <Txt variant="headline">Voice needs a speech model</Txt>
            <Txt variant="callout" tone="secondary">
              This phone can’t turn speech into text offline. musica can download a speech model
              once ({VOICE_MODEL_MB} MB); after that, everything you say stays on this phone.
            </Txt>
            <View style={styles.row}>
              <View style={styles.grow}>
                <Button title="Not now" kind="secondary" onPress={close} />
              </View>
              <View style={styles.grow}>
                <Button
                  title={`Download ${VOICE_MODEL_MB} MB`}
                  icon="cloud-download"
                  onPress={() => void acceptVoiceDownload()}
                />
              </View>
            </View>
          </>
        );
        break;
      case 'downloading':
        body = (
          <>
            <Txt variant="callout">
              Downloading the speech model… {Math.round(s.progress * 100)}%
            </Txt>
            <View style={[styles.track, { backgroundColor: colors.fillStrong }]}>
              <View
                style={[
                  styles.fill,
                  { width: `${Math.round(s.progress * 100)}%`, backgroundColor: colors.accent },
                ]}
              />
            </View>
          </>
        );
        break;
    }

  return (
    <Animated.View
      entering={FadeInDown.springify().damping(18)}
      exiting={FadeOutDown.duration(160)}
      style={styles.cardWrap}
    >
      <Pressable onPress={holdVoice} accessible={false}>
        <Glass intensity={70} style={[styles.card, { borderColor: colors.separator }]}>
          <View style={styles.cardBody}>{body}</View>
          <View style={styles.cardActions}>
            {!typing && s.phase !== 'downloading' && s.phase !== 'offer' && (
              <Pressable
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="Type a command instead"
                onPress={startTyping}
              >
                <Ionicons name="keypad-outline" size={20} color={colors.textSecondary} />
              </Pressable>
            )}
            {s.phase !== 'downloading' && (
              <Pressable
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="Close"
                onPress={close}
              >
                <Ionicons name="close" size={22} color={colors.textSecondary} />
              </Pressable>
            )}
          </View>
        </Glass>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  host: { flex: 1, justifyContent: 'flex-end', alignItems: 'flex-end' },
  micWrap: {
    width: MIC_SIZE,
    height: MIC_SIZE,
    marginRight: layout.gutter,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ring: { position: 'absolute', width: MIC_SIZE, height: MIC_SIZE, borderRadius: MIC_SIZE / 2 },
  mic: {
    width: MIC_SIZE,
    height: MIC_SIZE,
    borderRadius: MIC_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 6,
  },
  cardWrap: { alignSelf: 'stretch', marginHorizontal: space.lg, marginBottom: space.sm },
  card: {
    flexDirection: 'row',
    gap: space.md,
    padding: space.lg,
    borderRadius: radius.xl,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
  },
  cardBody: { flex: 1, gap: space.sm },
  cardActions: { gap: space.md, alignItems: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  grow: { flex: 1 },
  iconBox: {
    width: 48,
    height: 48,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.lg,
  },
  input: {
    borderRadius: radius.lg,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    fontSize: 16,
  },
  track: { height: 4, borderRadius: 2, overflow: 'hidden' },
  fill: { height: 4 },
});
