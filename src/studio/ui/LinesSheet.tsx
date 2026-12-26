import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '../../theme/ThemeProvider';
import { radius, space } from '../../theme/tokens';
import { fmtTime, Txt } from '../../ui/primitives';
import type { KaraokeLine } from '../melody';
import { endAtLine, type Section, startAtLine } from '../section';

const lineText = (l: KaraokeLine) => l.words.map((w) => w.text).join(' ');

/**
 * Every lyric line: tap one to jump there, or set where a recording starts and ends.
 */
export function LinesSheet({
  visible,
  onClose,
  lines,
  section,
  duration,
  canJump,
  onJump,
  onSection,
  onLoop,
  onDuet,
}: {
  visible: boolean;
  onClose: () => void;
  lines: KaraokeLine[];
  section: Section;
  duration: number;
  /** False while recording (the take can't skip around). */
  canJump: boolean;
  onJump: (seconds: number) => void;
  onSection: (s: Section) => void;
  /** Practice: loop this line. */
  onLoop?: (line: KaraokeLine) => void;
  /** Opens the duet parts (A / B / both per line). */
  onDuet?: () => void;
}) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close" />
      <View style={[styles.sheet, { backgroundColor: colors.elevated, paddingBottom: insets.bottom + space.md }]}>
        <View style={[styles.grabber, { backgroundColor: colors.separator }]} />
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Txt variant="headline" style={{ flex: 1 }}>
            Lyrics
          </Txt>
          {onDuet && (
            <Pressable
              style={[styles.chip, { backgroundColor: colors.fill }]}
              onPress={() => {
                onClose();
                onDuet();
              }}
              accessibilityRole="button"
            >
              <Txt variant="caption" style={styles.chipText}>
                Duet parts…
              </Txt>
            </Pressable>
          )}
        </View>
        <Txt variant="subhead" tone="secondary" style={{ marginBottom: space.sm }}>
          Tap a line to sing from there. Recording covers {fmtTime(section.start)} – {fmtTime(section.end)}.
        </Txt>
        <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ paddingBottom: space.md }}>
          {lines.map((l, i) => {
            const inside = l.start >= section.start - 0.5 && l.end <= section.end + 0.5;
            return (
              <View key={`${i}-${l.start}`} style={styles.row}>
                <Pressable
                  style={{ flex: 1, flexDirection: 'row', gap: space.md, opacity: canJump ? 1 : 0.6 }}
                  disabled={!canJump}
                  onPress={() => {
                    onJump(Math.max(0, l.start - 1));
                    onClose();
                  }}
                  accessibilityLabel={`Sing from ${lineText(l)}`}
                >
                  <Txt variant="subhead" tone="tertiary" style={styles.time}>
                    {fmtTime(l.start)}
                  </Txt>
                  <Txt variant="callout" style={{ flex: 1, opacity: inside ? 1 : 0.45 }} numberOfLines={2}>
                    {lineText(l) || '♪'}
                  </Txt>
                </Pressable>
                {onLoop && canJump && (
                  <Pressable
                    style={[styles.chip, { backgroundColor: colors.fill }]}
                    onPress={() => {
                      onLoop(l);
                      onClose();
                    }}
                    accessibilityLabel={`Loop ${lineText(l)}`}
                  >
                    <Txt variant="caption" style={styles.chipText}>
                      Loop
                    </Txt>
                  </Pressable>
                )}
                <Pressable
                  style={[styles.chip, { backgroundColor: colors.fill }]}
                  onPress={() => onSection(startAtLine(section, l, duration))}
                  accessibilityLabel={`Start recording at ${lineText(l)}`}
                >
                  <Txt variant="caption" style={styles.chipText}>
                    Start
                  </Txt>
                </Pressable>
                <Pressable
                  style={[styles.chip, { backgroundColor: colors.fill }]}
                  onPress={() => onSection(endAtLine(section, l, duration))}
                  accessibilityLabel={`End recording after ${lineText(l)}`}
                >
                  <Txt variant="caption" style={styles.chipText}>
                    End
                  </Txt>
                </Pressable>
              </View>
            );
          })}
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' },
  sheet: {
    maxHeight: '75%',
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingHorizontal: space.xl,
    paddingTop: space.sm,
    gap: 4,
  },
  grabber: { alignSelf: 'center', width: 36, height: 5, borderRadius: 3, marginBottom: space.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: 8 },
  time: { width: 40, letterSpacing: 0 },
  chip: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: radius.full },
  chipText: { letterSpacing: 0, fontWeight: '600' },
});
