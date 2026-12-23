import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet } from 'react-native';

import { useTheme } from '../../theme/ThemeProvider';
import { haptic, Txt } from '../../ui/primitives';
import { showActions } from '../../ui/sheets';
import { estimateLength, lengthLabel, REMIX_LENGTHS, type RemixLength } from '../length';
import { loadRemixLengths, setRemixLength, useRemixLengths } from '../settings';

const ORDER: RemixLength[] = ['short', 'medium', 'long'];

/** Album / evolution remix length (the Settings → Remixes choice), with a rough duration. */
export function LengthPicker({
  kind,
  durations,
}: {
  kind: 'album' | 'evolution';
  durations: number[];
}) {
  const { colors } = useTheme();
  const length = useRemixLengths((s) => s[kind]);
  useEffect(() => {
    void loadRemixLengths();
  }, []);
  const key = durations.join(',');
  const [estimates, setEstimates] = useState<Record<RemixLength, string> | null>(null);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const out = {} as Record<RemixLength, string>;
      for (const l of ORDER) {
        await new Promise((r) => setTimeout(r, 0));
        if (cancelled) return;
        const ds = key.split(',').map(Number);
        out[l] = lengthLabel(estimateLength(ds, REMIX_LENGTHS[l].scale, kind));
      }
      if (!cancelled) setEstimates(out);
    })();
    return () => {
      cancelled = true;
    };
  }, [key, kind]);
  if (durations.length < 2) return null;
  const about = (l: RemixLength) =>
    estimates ? ` · ${estimates[l].replace('About ', 'about ')}` : '';
  return (
    <Pressable
      style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]}
      accessibilityRole="button"
      accessibilityLabel={`Length: ${REMIX_LENGTHS[length].label}${about(length)}`}
      onPress={() => {
        haptic.tap();
        showActions({
          title: kind === 'album' ? 'Album remix length' : 'Evolution remix length',
          subtitle: 'Also in Settings → Remixes',
          actions: ORDER.map((l) => ({
            label: `${REMIX_LENGTHS[l].label}${about(l)}`,
            icon: 'time-outline' as const,
            selected: l === length,
            onPress: () => void setRemixLength(kind, l),
          })),
        });
      }}
    >
      <Txt variant="callout" style={{ fontWeight: '600', flex: 1 }}>
        Length
      </Txt>
      <Txt variant="callout" tone="secondary">
        {REMIX_LENGTHS[length].label}
        {about(length)}
      </Txt>
      <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36 },
});
