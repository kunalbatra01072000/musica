import { Ionicons } from '@expo/vector-icons';
import Constants from 'expo-constants';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { exportBackup, pickAndRestore } from '@/backup/backup';
import { useQuery } from '@/hooks/useQuery';
import { pickAudioFiles, pickFolder, pickLyricsFiles } from '@/import/sources';
import { toast, useToast } from '@/store/toast';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space, type ThemeMode } from '@/theme/tokens';
import { Card, Divider, haptic, type IconName, plural, Txt } from '@/ui/primitives';
import { ScreenHeader, useBottomPad } from '@/ui/Screen';
import { confirm, showActions } from '@/ui/sheets';

const fmtBytes = (n: number) =>
  n > 1e9
    ? `${(n / 1e9).toFixed(1)} GB`
    : n > 1e6
      ? `${Math.round(n / 1e6)} MB`
      : `${Math.round(n / 1e3)} KB`;

function Row({
  icon,
  color,
  title,
  value,
  onPress,
}: {
  icon: IconName;
  color: string;
  title: string;
  value?: string;
  onPress?: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.fill }]}
      accessibilityRole={onPress ? 'button' : undefined}
    >
      <View style={[styles.icon, { backgroundColor: color }]}>
        <Ionicons name={icon} size={16} color="#fff" />
      </View>
      <Txt variant="body" style={{ flex: 1 }}>
        {title}
      </Txt>
      {value && (
        <Txt variant="callout" tone="secondary">
          {value}
        </Txt>
      )}
      {onPress && <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />}
    </Pressable>
  );
}

function ThemePicker() {
  const { mode, setMode, colors } = useTheme();
  const opts: { key: ThemeMode; label: string; icon: IconName }[] = [
    { key: 'system', label: 'Auto', icon: 'phone-portrait-outline' },
    { key: 'light', label: 'Light', icon: 'sunny-outline' },
    { key: 'dark', label: 'Dark', icon: 'moon-outline' },
  ];
  return (
    <View style={[styles.segment, { backgroundColor: colors.fill }]}>
      {opts.map((o) => {
        const active = mode === o.key;
        return (
          <Pressable
            key={o.key}
            onPress={() => {
              haptic.tap();
              setMode(o.key);
            }}
            style={[
              styles.segItem,
              active && { backgroundColor: colors.elevated, shadowOpacity: 0.12 },
            ]}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
          >
            <Ionicons name={o.icon} size={16} color={active ? colors.text : colors.textSecondary} />
            <Txt
              variant="subhead"
              tone={active ? 'primary' : 'secondary'}
              style={{ fontWeight: '600' }}
            >
              {o.label}
            </Txt>
          </Pressable>
        );
      })}
    </View>
  );
}

async function runExport(includeAudio: boolean) {
  const t = useToast.getState();
  const id = t.show({ message: 'Preparing backup…', icon: 'archive', progress: 0, sticky: true });
  try {
    await exportBackup(includeAudio, (f) => useToast.getState().update(id, { progress: f }));
    useToast.getState().hide(id);
  } catch (e) {
    useToast.getState().hide(id);
    toast(`Backup failed: ${(e as Error).message}`, 'alert-circle');
  }
}

function startRestore() {
  confirm({
    title: 'Restore backup?',
    message: 'Replaces your current library and playlists.',
    confirm: 'Choose backup',
    destructive: true,
    onConfirm: async () => {
      const id = useToast
        .getState()
        .show({ message: 'Restoring…', icon: 'refresh', progress: 0, sticky: true });
      try {
        const res = await pickAndRestore((f) => useToast.getState().update(id, { progress: f }));
        useToast.getState().hide(id);
        if (res)
          toast(
            `Restored ${plural(res.tracks, 'song')}${res.missing ? ` · ${res.missing} missing files skipped` : ''}`,
            'checkmark-circle',
          );
      } catch (e) {
        useToast.getState().hide(id);
        toast(`Restore failed: ${(e as Error).message}`, 'alert-circle');
      }
    },
  });
}

export default function Settings() {
  const pad = useBottomPad();
  const { data: stats } = useQuery((db) =>
    db.get<{ n: number; size: number; dur: number }>(
      'SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS size, COALESCE(SUM(duration), 0) AS dur FROM tracks',
    ),
  );
  const total = stats?.dur ?? 0;
  const length = total >= 3600 ? `${Math.round(total / 3600)} hr` : `${Math.round(total / 60)} min`;

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: pad }}>
      <ScreenHeader title="Settings" />
      <View style={styles.body}>
        <Txt variant="caption" tone="secondary" style={styles.label}>
          APPEARANCE
        </Txt>
        <ThemePicker />

        <Txt variant="caption" tone="secondary" style={styles.label}>
          LIBRARY
        </Txt>
        <Card>
          <Row
            icon="musical-notes"
            color="#6B4EFF"
            title="Songs"
            value={stats ? plural(stats.n, 'song') : '—'}
          />
          <Divider inset={56} />
          <Row
            icon="server"
            color="#3E63DD"
            title="Storage"
            value={stats ? `${fmtBytes(stats.size)} · ${length}` : '—'}
          />
          <Divider inset={56} />
          <Row
            icon="document"
            color="#12A594"
            title="Import files"
            onPress={() => void pickAudioFiles()}
          />
          <Divider inset={56} />
          <Row
            icon="folder-open"
            color="#F76B15"
            title="Import folder"
            onPress={() => void pickFolder()}
          />
          <Divider inset={56} />
          <Row
            icon="document-text"
            color="#D6409F"
            title="Import lyrics"
            onPress={() => void pickLyricsFiles()}
          />
        </Card>

        <Txt variant="caption" tone="secondary" style={styles.label}>
          BACKUP
        </Txt>
        <Card>
          <Row
            icon="archive"
            color="#30A46C"
            title="Export"
            onPress={() =>
              showActions({
                title: 'Export backup',
                actions: [
                  {
                    label: 'Library only',
                    icon: 'albums-outline',
                    onPress: () => void runExport(false),
                  },
                  {
                    label: 'Library + music files',
                    icon: 'musical-notes-outline',
                    onPress: () => void runExport(true),
                  },
                ],
              })
            }
          />
          <Divider inset={56} />
          <Row icon="refresh" color="#8E4EC6" title="Restore" onPress={startRestore} />
        </Card>

        <Txt variant="caption" tone="tertiary" style={styles.footer}>
          musica {Constants.expoConfig?.version ?? ''} · Everything stays on this device
        </Txt>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: layout.gutter },
  label: { marginTop: space.xxl, marginBottom: space.sm, marginLeft: space.xs },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    height: 52,
  },
  icon: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  segment: { flexDirection: 'row', borderRadius: radius.lg, padding: 4 },
  segItem: {
    flex: 1,
    flexDirection: 'row',
    gap: 6,
    alignItems: 'center',
    justifyContent: 'center',
    height: 38,
    borderRadius: radius.md,
    shadowColor: '#000',
    shadowOpacity: 0,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
  },
  footer: { textAlign: 'center', marginTop: space.xxxl, letterSpacing: 0 },
});
