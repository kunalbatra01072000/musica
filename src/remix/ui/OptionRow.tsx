import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '../../theme/ThemeProvider';
import { haptic, type IconName, Txt } from '../../ui/primitives';
import { showActions } from '../../ui/sheets';

export interface Option<T extends string> {
  value: T;
  label: string;
  /** Shown after the label in the sheet. */
  hint?: string;
  icon: IconName;
}

/** A "Label   Value ›" row that picks one of a few options from a sheet. */
export function OptionRow<T extends string>({
  label,
  value,
  options,
  onChange,
  note,
}: {
  label: string;
  value: T;
  options: Option<T>[];
  onChange: (v: T) => void;
  /** Small text under the row (what the choice does). */
  note?: string;
}) {
  const { colors } = useTheme();
  const current = options.find((o) => o.value === value) ?? options[0]!;
  return (
    <View>
      <Pressable
        style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${current.label}`}
        onPress={() => {
          haptic.tap();
          showActions({
            title: label,
            actions: options.map((o) => ({
              label: o.hint ? `${o.label} · ${o.hint}` : o.label,
              icon: o.icon,
              selected: o.value === value,
              onPress: () => onChange(o.value),
            })),
          });
        }}
      >
        <Txt variant="callout" style={{ fontWeight: '600', flex: 1 }}>
          {label}
        </Txt>
        <Txt variant="callout" tone="secondary">
          {current.label}
        </Txt>
        <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
      </Pressable>
      {!!note && (
        <Txt variant="caption" tone="secondary">
          {note}
        </Txt>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36 },
});
