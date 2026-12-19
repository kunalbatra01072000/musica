import { StyleSheet, TextInput, type TextInputProps, View } from 'react-native';

import { useTheme } from '../theme/ThemeProvider';
import { radius, space, type as typeScale } from '../theme/tokens';
import { Txt } from './primitives';

export function Field({ label, style, ...rest }: TextInputProps & { label: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.wrap}>
      <Txt variant="caption" tone="secondary" style={styles.label}>
        {label.toUpperCase()}
      </Txt>
      <TextInput
        placeholderTextColor={colors.textTertiary}
        style={[
          typeScale.body,
          styles.input,
          { color: colors.text, backgroundColor: colors.fill },
          style,
        ]}
        accessibilityLabel={label}
        {...rest}
      />
    </View>
  );
}

export function FieldRow({ children }: { children: React.ReactNode }) {
  return <View style={{ flexDirection: 'row', gap: space.md }}>{children}</View>;
}

const styles = StyleSheet.create({
  wrap: { gap: 6, flex: 1 },
  label: { marginLeft: space.xs },
  input: { height: 46, borderRadius: radius.md, paddingHorizontal: space.md },
});
