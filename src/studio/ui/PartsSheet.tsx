import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '../../theme/ThemeProvider';
import { radius, space } from '../../theme/tokens';
import { Button, fmtTime, Txt } from '../../ui/primitives';
import type { KaraokeLine } from '../melody';
import { alternateVerses, isDuet, type Part, type Singing } from '../parts';

const lineText = (l: KaraokeLine) => l.words.map((w) => w.text).join(' ');

/** Part colours, also used by the lyrics. */
export const PART_COLOR = { A: '#FFD54A', B: '#7FD1FF' } as const;

const PARTS: { value: Part; label: string }[] = [
  { value: 'A', label: 'A' },
  { value: 'B', label: 'B' },
  { value: 'both', label: 'Both' },
];

/** Duets: mark each line as part A, B or both, and pick the part you sing. */
export function PartsSheet({
  visible,
  onClose,
  lines,
  parts,
  onParts,
  singing,
  onSinging,
  locked,
}: {
  visible: boolean;
  onClose: () => void;
  lines: KaraokeLine[];
  parts: Part[];
  onParts: (p: Part[]) => void;
  singing: Singing;
  onSinging: (s: Singing) => void;
  /** While recording: parts can't change. */
  locked: boolean;
}) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const duet = isDuet(parts);
  const choices: { value: Singing; label: string }[] = [
    { value: null, label: 'All lines' },
    { value: 'A', label: 'Part A' },
    { value: 'B', label: 'Part B' },
  ];
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close" />
      <View
        style={[
          styles.sheet,
          { backgroundColor: colors.elevated, paddingBottom: insets.bottom + space.md },
        ]}
      >
        <View style={[styles.grabber, { backgroundColor: colors.separator }]} />
        <Txt variant="headline">Duet parts</Txt>
        <Txt variant="subhead" tone="secondary">
          Mark lines as part A or B. Sing one part: the other part&apos;s lines show on the right
          with the singer up, and only yours are scored. Then use Sing the other part on your
          recording to add the second voice.
        </Txt>
        <Txt variant="caption" tone="secondary" style={{ letterSpacing: 0 }}>
          YOU SING
        </Txt>
        <View style={styles.segment} accessibilityRole="radiogroup">
          {choices.map((c) => {
            const on = singing === c.value;
            const off = c.value !== null && !duet;
            return (
              <Pressable
                key={c.label}
                disabled={locked || off}
                onPress={() => onSinging(c.value)}
                style={[
                  styles.segmentItem,
                  { backgroundColor: on ? colors.accent : colors.fill, opacity: off ? 0.4 : 1 },
                ]}
                accessibilityRole="radio"
                accessibilityState={{ selected: on, disabled: locked || off }}
              >
                <Txt variant="subhead" style={{ fontWeight: '600', color: on ? '#fff' : colors.text }}>
                  {c.label}
                </Txt>
              </Pressable>
            );
          })}
        </View>
        <View style={{ flexDirection: 'row', gap: space.sm }}>
          <Button
            title="Alternate verses"
            icon="swap-horizontal"
            kind="secondary"
            disabled={locked}
            onPress={() => onParts(alternateVerses(lines))}
            style={{ flex: 1 }}
          />
          <Button
            title="Clear"
            kind="ghost"
            disabled={locked || !parts.some((p) => p !== 'both')}
            onPress={() => {
              onParts(lines.map(() => 'both'));
              onSinging(null);
            }}
          />
        </View>
        <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ paddingBottom: space.md }}>
          {lines.map((l, i) => (
            <View key={`${i}-${l.start}`} style={styles.row}>
              <Txt variant="subhead" tone="tertiary" style={styles.time}>
                {fmtTime(l.start)}
              </Txt>
              <Txt variant="callout" style={{ flex: 1 }} numberOfLines={2}>
                {lineText(l) || '♪'}
              </Txt>
              {PARTS.map((p) => {
                const on = (parts[i] ?? 'both') === p.value;
                const tint = p.value === 'both' ? colors.accent : PART_COLOR[p.value];
                return (
                  <Pressable
                    key={p.value}
                    disabled={locked}
                    onPress={() => onParts(parts.map((x, j) => (j === i ? p.value : x)))}
                    style={[
                      styles.chip,
                      { backgroundColor: on ? tint : colors.fill },
                    ]}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: on }}
                    accessibilityLabel={`${lineText(l)}: ${p.value === 'both' ? 'both parts' : `part ${p.value}`}`}
                  >
                    <Txt
                      variant="caption"
                      style={[styles.chipText, { color: on && p.value !== 'both' ? '#000' : on ? '#fff' : colors.text }]}
                    >
                      {p.label}
                    </Txt>
                  </Pressable>
                );
              })}
            </View>
          ))}
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: {
    maxHeight: '85%',
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingHorizontal: space.xl,
    paddingTop: space.sm,
    gap: space.sm,
  },
  grabber: { alignSelf: 'center', width: 36, height: 5, borderRadius: 3, marginBottom: space.sm },
  segment: { flexDirection: 'row', gap: space.xs },
  segmentItem: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 8,
    borderRadius: radius.full,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingVertical: 6 },
  time: { width: 40, letterSpacing: 0 },
  chip: { minWidth: 34, alignItems: 'center', paddingHorizontal: 8, paddingVertical: 6, borderRadius: radius.full },
  chipText: { letterSpacing: 0, fontWeight: '700' },
});
