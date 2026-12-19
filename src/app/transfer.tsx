import { Ionicons } from '@expo/vector-icons';
import Constants from 'expo-constants';
import { Directory, Paths } from 'expo-file-system';
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';

import { enqueueImport, useImport } from '@/import/queue';
import { importLyricsFiles, isAudioName } from '@/import/sources';
import { MusicaMedia } from '@/native/media';
import { uploadPage } from '@/transfer/page';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space } from '@/theme/tokens';
import { Card, EmptyState, plural, Txt } from '@/ui/primitives';
import { PageHeader, useBottomPad } from '@/ui/Screen';

const PORTS = [8080, 8181, 8888, 9090];

type Status = { state: 'starting' } | { state: 'ready'; url: string } | { state: 'error'; message: string };

const fmtMb = (b: number) => (b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);

export default function Transfer() {
  const { colors } = useTheme();
  const pad = useBottomPad();
  const [status, setStatus] = useState<Status>({ state: 'starting' });
  const [received, setReceived] = useState<{ name: string; size: number }[]>([]);
  const importing = useImport((s) => s.running);
  const imported = useImport((s) => s.added);

  useEffect(() => {
    const media = MusicaMedia;
    if (!media) return;
    let alive = true;
    const dir = new Directory(Paths.cache, 'transfer');
    dir.create({ idempotent: true, intermediates: true });
    const sub = media.addListener('onUpload', (e) => {
      setReceived((r) => [{ name: e.name, size: e.size }, ...r]);
      if (e.name.toLowerCase().endsWith('.lrc')) void importLyricsFiles([{ uri: e.uri, name: e.name }]);
      else if (isAudioName(e.name)) enqueueImport([{ uri: e.uri, name: e.name, temporary: true }]);
    });
    media.setKeepAwake(true);
    void (async () => {
      const page = uploadPage(Constants.deviceName ?? 'your phone');
      for (const port of PORTS) {
        try {
          const r = await media.startServer(port, dir.uri, page);
          const ip = r.ip ?? media.lanAddress();
          if (!alive) return;
          setStatus(
            ip
              ? { state: 'ready', url: `http://${ip}${r.port === 80 ? '' : `:${r.port}`}` }
              : { state: 'error', message: 'Connect your phone to Wi-Fi' },
          );
          return;
        } catch {
          // port busy: try the next one
        }
      }
      if (alive) setStatus({ state: 'error', message: "Couldn't start the transfer server" });
    })();
    return () => {
      alive = false;
      sub.remove();
      media.stopServer();
      media.setKeepAwake(false);
    };
  }, []);

  if (!MusicaMedia)
    return (
      <View style={{ flex: 1 }}>
        <PageHeader title="Wi‑Fi transfer" />
        <EmptyState icon="cloud-offline-outline" title="Install the latest musica build to use Wi‑Fi transfer" />
      </View>
    );

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: pad }}>
      <PageHeader title="Wi‑Fi transfer" subtitle="Send music from your computer" />
      <View style={styles.body}>
        <Card style={styles.hero}>
          <View style={[styles.icon, { backgroundColor: colors.accentSoft }]}>
            <Ionicons name={status.state === 'error' ? 'wifi-outline' : 'laptop-outline'} size={26} color={colors.accent} />
          </View>
          {status.state === 'starting' && (
            <Txt variant="headline" tone="secondary">
              Starting…
            </Txt>
          )}
          {status.state === 'error' && <Txt variant="headline">{status.message}</Txt>}
          {status.state === 'ready' && (
            <>
              <Txt variant="subhead" tone="secondary">
                On a computer on the same Wi‑Fi, open
              </Txt>
              <Txt variant="title" selectable style={{ color: colors.accent, textAlign: 'center' }}>
                {status.url}
              </Txt>
              <Txt variant="subhead" tone="secondary" style={{ textAlign: 'center' }}>
                and drop your songs in. Keep this screen open.
              </Txt>
            </>
          )}
        </Card>

        {(received.length > 0 || importing) && (
          <Txt variant="caption" tone="secondary" style={styles.label}>
            {importing ? 'ADDING TO YOUR LIBRARY…' : `${plural(imported, 'SONG').toUpperCase()} ADDED`}
          </Txt>
        )}
        {received.map((r, i) => (
          <Animated.View key={`${r.name}-${i}`} entering={FadeInDown.duration(220)}>
            <View style={[styles.file, { backgroundColor: colors.surface }]}>
              <Ionicons
                name={r.name.toLowerCase().endsWith('.lrc') ? 'document-text-outline' : 'musical-note'}
                size={18}
                color={colors.accent}
              />
              <Txt variant="callout" numberOfLines={1} style={{ flex: 1 }}>
                {r.name}
              </Txt>
              <Txt variant="subhead" tone="tertiary">
                {fmtMb(r.size)}
              </Txt>
            </View>
          </Animated.View>
        ))}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: layout.gutter, gap: space.sm },
  hero: { alignItems: 'center', gap: space.sm, padding: space.xl },
  icon: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', marginBottom: space.xs },
  label: { marginTop: space.lg, marginBottom: space.xs, marginLeft: space.xs },
  file: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    height: 52,
    borderRadius: radius.lg,
  },
});
