import { Ionicons } from '@expo/vector-icons';
import { ScrollView, StyleSheet, View } from 'react-native';

import type { SkippedFile } from '../import/queue';
import { useTheme } from '../theme/ThemeProvider';
import { layout, space } from '../theme/tokens';
import { plural, Txt } from './primitives';
import { showCustomSheet } from './sheets';

/** Lists the files an import left out, with the reason for each. */
export function showSkipped(files: SkippedFile[]) {
  showCustomSheet(() => <Skipped files={files} />);
}

function Skipped({ files }: { files: SkippedFile[] }) {
  const { colors } = useTheme();
  return (
    <View style={styles.wrap}>
      <Txt variant="headline" style={styles.title}>
        {plural(files.length, 'file')} skipped
      </Txt>
      <ScrollView style={{ flexGrow: 0 }}>
        {files.map((f, i) => (
          <View key={`${i}:${f.name}`} style={styles.row}>
            <Ionicons name="alert-circle-outline" size={22} color={colors.textTertiary} />
            <View style={{ flex: 1 }}>
              <Txt variant="callout" numberOfLines={2} style={{ fontWeight: '600' }}>
                {f.name}
              </Txt>
              <Txt variant="subhead" tone="secondary">
                {f.reason}
              </Txt>
            </View>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingBottom: space.md, maxHeight: 560 },
  title: { paddingHorizontal: layout.gutter, paddingBottom: space.md },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: space.md,
    paddingHorizontal: layout.gutter,
    paddingVertical: space.sm,
  },
});
