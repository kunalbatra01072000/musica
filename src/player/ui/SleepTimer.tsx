import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useTheme } from '../../theme/ThemeProvider';
import { radius, space } from '../../theme/tokens';
import { IconButton, Txt } from '../../ui/primitives';
import { showCustomSheet } from '../../ui/sheets';
import { toast } from '../../store/toast';
import { cancelSleep, type SleepMode, sleepLabel, startSleep, useSleep } from '../sleep';

const CHOICES: { label: string; mode: SleepMode }[] = [
  { label: '15 minutes', mode: { kind: 'minutes', minutes: 15 } },
  { label: '30 minutes', mode: { kind: 'minutes', minutes: 30 } },
  { label: '45 minutes', mode: { kind: 'minutes', minutes: 45 } },
  { label: '1 hour', mode: { kind: 'minutes', minutes: 60 } },
  { label: 'End of this song', mode: { kind: 'songs', songs: 1 } },
  { label: 'After 3 songs', mode: { kind: 'songs', songs: 3 } },
];

/** Re-renders every second while a minutes timer runs, for its countdown. */
export function useSleepLabel(): string | null {
  const s = useSleep();
  const [, tick] = useState(0);
  useEffect(() => {
    if (s.mode?.kind !== 'minutes') return;
    const id = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [s.mode]);
  return sleepLabel(s);
}

export function setSleep(mode: SleepMode, label: string) {
  startSleep(mode);
  toast(
    mode.kind === 'songs' && mode.songs === 1
      ? 'Music stops after this song'
      : `Sleep timer · ${label}`,
    'moon',
  );
}

export function openSleepSheet() {
  showCustomSheet((close) => <SleepSheet close={close} />);
}

function SleepSheet({ close }: { close: () => void }) {
  const { colors } = useTheme();
  const label = useSleepLabel();
  return (
    <View style={{ gap: space.sm, paddingHorizontal: space.xl, paddingBottom: space.md }}>
      <Txt variant="headline">Sleep timer</Txt>
      <Txt variant="subhead" tone="secondary">
        {label
          ? `${label}. The music fades out over the last few seconds.`
          : 'The music fades out, then stops.'}
      </Txt>
      <View style={styles.grid}>
        {CHOICES.map((c) => (
          <Pressable
            key={c.label}
            accessibilityRole="button"
            onPress={() => {
              setSleep(c.mode, c.label);
              close();
            }}
            style={({ pressed }) => [
              styles.choice,
              { backgroundColor: pressed ? colors.fillStrong : colors.fill },
            ]}
          >
            <Txt variant="callout" style={{ fontWeight: '600' }}>
              {c.label}
            </Txt>
          </Pressable>
        ))}
      </View>
      {label && (
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            cancelSleep();
            toast('Sleep timer off', 'moon-outline');
            close();
          }}
          style={({ pressed }) => [styles.off, pressed && { opacity: 0.6 }]}
        >
          <Ionicons name="close-circle" size={18} color={colors.danger} />
          <Txt variant="callout" tone="danger" style={{ fontWeight: '600' }}>
            Turn off timer
          </Txt>
        </Pressable>
      )}
    </View>
  );
}

/** The moon in the player's bottom row; filled while a timer runs. */
export function SleepButton({ activeColor }: { activeColor: string }) {
  const label = useSleepLabel();
  return (
    <IconButton
      name={label ? 'moon' : 'moon-outline'}
      label={label ? `Sleep timer: ${label}` : 'Sleep timer'}
      color={label ? activeColor : '#fff'}
      onPress={openSleepSheet}
    />
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.sm },
  choice: {
    flexBasis: '45%',
    flexGrow: 1,
    paddingVertical: space.md,
    alignItems: 'center',
    borderRadius: radius.lg,
  },
  off: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: space.xs,
    paddingVertical: space.md,
  },
});
