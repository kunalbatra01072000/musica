import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { StudioMixSettings } from '../../db/repos/studio';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, space } from '../../theme/tokens';
import { type IconName, Txt } from '../../ui/primitives';
import { Slider } from '../../ui/Slider';
import { presetOf, VOCAL_PRESETS, withPreset } from '../presets';

type Level = 'music' | 'guide' | 'voice' | 'echo' | 'reverb';

const LEVELS: { key: Level; label: string; icon: IconName; hint?: string }[] = [
  { key: 'music', label: 'Music', icon: 'musical-notes' },
  {
    key: 'guide',
    label: 'Guide vocal',
    icon: 'person',
    hint: 'The original singer, softly, to help you along',
  },
  { key: 'voice', label: 'Your voice', icon: 'mic' },
  { key: 'echo', label: 'Echo', icon: 'repeat' },
  { key: 'reverb', label: 'Reverb', icon: 'sparkles' },
];

/** Levels and effects, plus hearing yourself (live) when there's a monitor. */
export function MixSheet({
  visible,
  onClose,
  mix,
  onChange,
  monitor,
  onMonitor,
  headphones,
  bluetooth,
  note,
  layered,
}: {
  visible: boolean;
  onClose: () => void;
  mix: StudioMixSettings;
  onChange: (m: StudioMixSettings) => void;
  /** null: no monitoring control (re-mixing a recording). */
  monitor: boolean | null;
  onMonitor?: (on: boolean) => void;
  headphones?: boolean;
  /** Playing over Bluetooth (too much delay to hear yourself). */
  bluetooth?: boolean;
  /** Shown under the title (e.g. why some of the song can't be mixed out). */
  note?: string;
  /**
   * Singing over a recording: "Music" is the backing (the song and your earlier voice); with
   * `guideBaked` the guide singer is part of it, so it has no slider of its own.
   */
  layered?: { guideBaked: boolean } | null;
}) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const preset = presetOf(mix);
  // Echo and reverb sliders: shown when asked for, or for your own mix (no preset matches).
  const [advanced, setAdvanced] = useState(false);
  const showFx = advanced || !preset;
  const levels = LEVELS.filter((l) => !(l.key === 'guide' && layered?.guideBaked)).map((l) =>
    l.key === 'music' && layered
      ? { ...l, label: 'Backing', icon: 'layers' as IconName, hint: 'The song and your earlier take' }
      : l.key === 'voice' && layered
        ? { ...l, label: 'Your new voice' }
        : l,
  );
  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      {/* Modals are separate native windows on Android: the sliders' gestures need their own root. */}
      <GestureHandlerRootView style={{ flex: 1 }}>
        <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close" />
        <View
          style={[
            styles.sheet,
            { backgroundColor: colors.elevated, paddingBottom: insets.bottom + space.lg },
          ]}
        >
          <View style={[styles.grabber, { backgroundColor: colors.separator }]} />
          <Txt variant="headline" style={{ marginBottom: space.sm }}>
            Mix
          </Txt>
          {note && (
            <View style={[styles.note, { backgroundColor: colors.fill }]}>
              <Ionicons name="information-circle" size={16} color={colors.textSecondary} />
              <Txt variant="caption" tone="secondary" style={{ flex: 1, letterSpacing: 0 }}>
                {note}
              </Txt>
            </View>
          )}
          {levels
            .filter((l) => l.key !== 'echo' && l.key !== 'reverb')
            .map((l) => (
            <View key={l.key} style={styles.row}>
              <View style={styles.label}>
                <Ionicons name={l.icon} size={16} color={colors.textSecondary} />
                <Txt variant="callout" style={{ flex: 1 }}>
                  {l.label}
                </Txt>
                <Txt variant="subhead" tone="tertiary">
                  {Math.round(mix[l.key] * 100)}%
                </Txt>
              </View>
              {l.hint && (
                <Txt variant="caption" tone="tertiary" style={{ letterSpacing: 0 }}>
                  {l.hint}
                </Txt>
              )}
              <Slider
                value={mix[l.key]}
                onChange={(v) => onChange({ ...mix, [l.key]: v })}
                accessibilityLabel={l.label}
              />
            </View>
          ))}
          <View style={styles.label}>
            <Ionicons name="color-wand" size={16} color={colors.textSecondary} />
            <Txt variant="callout" style={{ flex: 1 }}>
              Voice effect
            </Txt>
            <Pressable
              hitSlop={8}
              onPress={() => setAdvanced((a) => !a)}
              accessibilityRole="button"
              accessibilityState={{ expanded: showFx }}
            >
              <Txt variant="subhead" tone="accent">
                {showFx ? (preset ? 'Hide echo & reverb' : 'Your own mix') : 'Echo & reverb'}
              </Txt>
            </Pressable>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.presets}>
            {VOCAL_PRESETS.map((p) => {
              const on = preset?.id === p.id;
              return (
                <Pressable
                  key={p.id}
                  onPress={() => onChange(withPreset(mix, p))}
                  style={[
                    styles.preset,
                    { backgroundColor: on ? colors.accent : colors.fill },
                  ]}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={`${p.label} voice effect`}
                >
                  <Ionicons name={p.icon} size={14} color={on ? '#fff' : colors.text} />
                  <Txt variant="subhead" style={{ color: on ? '#fff' : colors.text, fontWeight: '600' }}>
                    {p.label}
                  </Txt>
                </Pressable>
              );
            })}
          </ScrollView>
          {showFx &&
            levels
              .filter((l) => l.key === 'echo' || l.key === 'reverb')
              .map((l) => (
                <View key={l.key} style={styles.row}>
                  <View style={styles.label}>
                    <Ionicons name={l.icon} size={16} color={colors.textSecondary} />
                    <Txt variant="callout" style={{ flex: 1 }}>
                      {l.label}
                    </Txt>
                    <Txt variant="subhead" tone="tertiary">
                      {Math.round(mix[l.key] * 100)}%
                    </Txt>
                  </View>
                  <Slider
                    value={mix[l.key]}
                    onChange={(v) => onChange({ ...mix, [l.key]: v })}
                    accessibilityLabel={l.label}
                  />
                </View>
              ))}
          {monitor !== null && (
            <View style={[styles.monitor, { borderTopColor: colors.separator }]}>
              <View style={{ flex: 1 }}>
                <Txt variant="callout" style={{ fontWeight: '600' }}>
                  Hear yourself
                </Txt>
                <Txt variant="subhead" tone="secondary">
                  {headphones
                    ? 'Your voice with echo and reverb in your headphones'
                    : bluetooth
                      ? 'Off with Bluetooth: it delays the sound, so your voice would echo late. Use wired headphones to hear yourself; your take is still recorded and lined up.'
                      : 'Plug in wired headphones to hear yourself live'}
                </Txt>
              </View>
              <Switch
                value={monitor && !!headphones}
                disabled={!headphones}
                onValueChange={(v) => onMonitor?.(v)}
                trackColor={{ true: colors.accent }}
                thumbColor="#FFFFFF"
                accessibilityLabel="Hear yourself"
              />
            </View>
          )}
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)' },
  sheet: {
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingHorizontal: space.xl,
    paddingTop: space.sm,
    gap: space.sm,
  },
  grabber: { alignSelf: 'center', width: 36, height: 5, borderRadius: 3, marginBottom: space.sm },
  row: { gap: 2 },
  presets: { gap: space.sm, paddingVertical: 2 },
  preset: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    height: 34,
    borderRadius: radius.full,
  },
  note: {
    flexDirection: 'row',
    gap: space.sm,
    padding: space.sm,
    borderRadius: radius.md,
    marginBottom: space.xs,
  },
  label: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  monitor: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: space.md,
    marginTop: space.sm,
  },
});
