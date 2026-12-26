import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';

import { useQuery } from '../hooks/useQuery';
import { pickAudioFiles, pickFolder } from '../import/sources';
import { useTheme } from '../theme/ThemeProvider';
import { layout, radius, space } from '../theme/tokens';
import { type IconName, Txt } from './primitives';

/** Whether the library has any songs (undefined while it's being read). */
export function useHasMusic(): boolean | undefined {
  const { data } = useQuery(async (db) => !!(await db.get('SELECT 1 AS x FROM tracks LIMIT 1')));
  return data;
}

const WAYS: { icon: IconName; title: string; detail: string; go: () => void }[] = [
  {
    icon: 'document-outline',
    title: 'Pick files',
    detail: 'MP3, M4A, FLAC or WAV from this phone',
    go: () => void pickAudioFiles(),
  },
  {
    icon: 'folder-open-outline',
    title: 'Import a folder',
    detail: 'Every song in it, with its .lrc lyrics',
    go: () => void pickFolder(),
  },
  {
    icon: 'desktop-outline',
    title: 'From a computer',
    detail: 'Drag songs into a page on the same Wi‑Fi',
    go: () => router.push('/transfer'),
  },
];

/** First launch (and any time the library is empty): what musica is and how to add music. */
export function Welcome() {
  const { colors } = useTheme();
  return (
    <Animated.View entering={FadeInDown.duration(260)} style={styles.wrap}>
      <View style={[styles.logo, { backgroundColor: colors.accentSoft }]}>
        <Ionicons name="musical-notes" size={34} color={colors.accent} />
      </View>
      <Txt variant="title" style={styles.center}>
        Welcome to musica
      </Txt>
      <Txt variant="callout" tone="secondary" style={styles.center}>
        Your music stays on this phone: no account, nothing uploaded. Bring your songs in to start.
      </Txt>
      <View style={{ gap: space.sm, alignSelf: 'stretch', marginTop: space.md }}>
        {WAYS.map((w) => (
          <Pressable
            key={w.title}
            onPress={w.go}
            accessibilityRole="button"
            accessibilityLabel={`${w.title}. ${w.detail}`}
            style={({ pressed }) => [
              styles.way,
              { backgroundColor: pressed ? colors.fillStrong : colors.surface },
            ]}
          >
            <View style={[styles.wayIcon, { backgroundColor: colors.accentSoft }]}>
              <Ionicons name={w.icon} size={20} color={colors.accent} />
            </View>
            <View style={{ flex: 1 }}>
              <Txt variant="body" style={{ fontWeight: '600' }}>
                {w.title}
              </Txt>
              <Txt variant="subhead" tone="secondary">
                {w.detail}
              </Txt>
            </View>
            <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
          </Pressable>
        ))}
      </View>
      <View style={styles.extras}>
        <Ionicons name="shield-checkmark-outline" size={16} color={colors.textSecondary} />
        <Txt variant="subhead" tone="secondary" style={{ flex: 1 }}>
          Extras stay off until you turn them on in Settings: internet lookups (lyrics, covers),
          karaoke and the voice model. Each asks before downloading anything.
        </Txt>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: layout.gutter,
    paddingTop: space.xxl,
  },
  logo: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space.sm,
  },
  center: { textAlign: 'center' },
  way: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: space.md,
    borderRadius: radius.lg,
  },
  wayIcon: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  extras: {
    flexDirection: 'row',
    gap: space.sm,
    alignItems: 'flex-start',
    marginTop: space.lg,
  },
});
