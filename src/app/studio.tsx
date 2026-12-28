import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native';

import { listRecordings, listStudioAssets } from '@/db/repos/studio';
import { useQuery } from '@/hooks/useQuery';
import { CHORD_MODEL, chordModelInstalled, deleteChordModel, tunerAvailable } from '@/guitar/model';
import { cancelStudioDownload, enableStudio } from '@/studio/enable';
import {
  deleteStudioModel,
  setStudioMode,
  STUDIO_MODEL,
  studioModelInstalled,
  useStudio,
  useStudioDownload,
} from '@/studio/model';
import { clearPrepared, unprepareSong } from '@/studio/prepare';
import { loadLatencies, saveLatency } from '@/studio/latency';
import { type CheckStage, runLatencyCheck } from '@/studio/latencyCheck';
import { userMessage } from '@/lib/errors';
import { toast } from '@/store/toast';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, space } from '@/theme/tokens';
import { Button, Card, Divider, haptic, type IconName, plural, Txt } from '@/ui/primitives';
import { PageHeader, useBottomPad } from '@/ui/Screen';
import { confirm } from '@/ui/sheets';

const fmtMb = (b: number) =>
  b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`;

const TIPS: { icon: IconName; text: string }[] = [
  {
    icon: 'mic',
    text: 'Tap the mic on any song (in the player or its ⋯ menu). The first time, musica gets it ready in the background (a few minutes) and lets you know; keep listening meanwhile.',
  },
  {
    icon: 'headset',
    text: 'Wired headphones work best: you can hear yourself with echo and reverb, and only your voice is recorded.',
  },
  {
    icon: 'pulse',
    text: 'Follow the notes: your voice shows as dots, green when you’re close to the note. Singing an octave lower counts too.',
  },
  {
    icon: 'swap-vertical',
    text: 'Too high or low? Change the key with − and +. Guide vocal brings back the singer softly.',
  },
  {
    icon: 'radio-button-on',
    text: 'Practice plays along without recording; tap a lyric line to jump there. Record counts 3-2-1, then records the chosen part: long intros and endings are skipped, and the chip above Record (or a long-press on a line) picks where to start and stop. Saved takes are in My recordings, ready to re-mix or share.',
  },
  {
    icon: 'repeat',
    text: 'Stuck on a line? Long-press it and choose Loop this line (or Loop in Lines): it plays over and over after a 3-2-1 count-in. Learn it starts with the singer loud and fades them out over three passes.',
  },
];

/** Settings → Studio: karaoke on/off, the model, prepared songs and recordings. */
export default function StudioSettings() {
  const { colors } = useTheme();
  const pad = useBottomPad();
  const enabled = useStudio((s) => s.enabled);
  const downloadProgress = useStudioDownload((s) => s.progress);
  const [chordModel, setChordModel] = useState(chordModelInstalled);
  const { data } = useQuery(async (db) => ({
    prepared: await listStudioAssets(db),
    recordings: (await listRecordings(db)).length,
  }));
  const prepared = data?.prepared ?? [];
  const { data: latencies, refresh: refreshLatencies } = useQuery(() => loadLatencies());
  const [checking, setChecking] = useState<CheckStage | 'starting' | null>(null);
  const checkTiming = async () => {
    setChecking('starting');
    try {
      const r = await runLatencyCheck(setChecking);
      toast(`${r.label}: takes are moved ${r.ms} ms earlier`, 'checkmark-circle');
      refreshLatencies();
    } catch (e) {
      toast(userMessage(e, 'Couldn’t check the timing'), 'alert-circle');
    } finally {
      setChecking(null);
    }
  };
  const preparedBytes = prepared.reduce((n, a) => n + a.size, 0);
  const model = studioModelInstalled();

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: pad }}>
      <PageHeader title="Studio" subtitle="Karaoke on your phone" />
      <View style={styles.body}>
        <Card>
          <View style={styles.row}>
            <View style={[styles.icon, { backgroundColor: '#FF3B30' }]}>
              <Ionicons name="mic" size={16} color="#fff" />
            </View>
            <Txt variant="body" style={{ flex: 1 }}>
              Studio mode
            </Txt>
            {downloadProgress !== null ? (
              <Pressable
                onPress={() =>
                  confirm({
                    title: 'Stop downloading?',
                    message: 'Studio stays off. You can download the singing model again any time.',
                    confirm: 'Stop download',
                    destructive: true,
                    onConfirm: cancelStudioDownload,
                  })
                }
                accessibilityRole="button"
                accessibilityLabel={`Downloading the singing model, ${Math.round(downloadProgress * 100)}%. Tap to cancel`}
              >
                <Txt variant="callout" tone="secondary">
                  Downloading… {Math.round(downloadProgress * 100)}%
                </Txt>
              </Pressable>
            ) : (
            <Switch
              value={enabled}
              onValueChange={(v) => {
                haptic.tap();
                if (v) enableStudio();
                else void setStudioMode(false);
              }}
              trackColor={{ true: colors.accent }}
              thumbColor="#FFFFFF"
              accessibilityLabel="Studio mode"
            />
            )}
          </View>
          <Divider inset={56} />
          <Pressable
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.fill }]}
            onPress={() => router.push('/karaoke')}
          >
            <View style={[styles.icon, { backgroundColor: '#FFB800' }]}>
              <Ionicons name="musical-notes" size={16} color="#fff" />
            </View>
            <Txt variant="body" style={{ flex: 1 }}>
              Karaoke
            </Txt>
            <Txt variant="callout" tone="secondary">
              {data ? `${data.prepared.length} ready` : ''}
            </Txt>
            <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
          </Pressable>
          <Divider inset={56} />
          <Pressable
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.fill }]}
            onPress={() => router.push('/recordings')}
          >
            <View style={[styles.icon, { backgroundColor: '#D6409F' }]}>
              <Ionicons name="albums" size={16} color="#fff" />
            </View>
            <Txt variant="body" style={{ flex: 1 }}>
              My recordings
            </Txt>
            <Txt variant="callout" tone="secondary">
              {data ? data.recordings : ''}
            </Txt>
            <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
          </Pressable>
          {tunerAvailable() && (
            <>
              <Divider inset={56} />
              <Pressable
                style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.fill }]}
                onPress={() => router.push('/tuner')}
                accessibilityRole="button"
              >
                <View style={[styles.icon, { backgroundColor: '#34C759' }]}>
                  <Ionicons name="speedometer" size={16} color="#fff" />
                </View>
                <Txt variant="body" style={{ flex: 1 }}>
                  Guitar tuner
                </Txt>
                <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
              </Pressable>
            </>
          )}
        </Card>

        <Txt variant="caption" tone="secondary" style={styles.label}>
          HOW IT WORKS
        </Txt>
        <Card style={{ padding: space.lg, gap: space.md }}>
          {TIPS.map((t) => (
            <View key={t.text} style={styles.tip}>
              <Ionicons name={t.icon} size={18} color={colors.accent} style={{ marginTop: 1 }} />
              <Txt variant="subhead" tone="secondary" style={{ flex: 1, lineHeight: 19 }}>
                {t.text}
              </Txt>
            </View>
          ))}
        </Card>

        {model && (
          <>
            <Txt variant="caption" tone="secondary" style={styles.label}>
              TIMING
            </Txt>
            <Card style={{ padding: space.lg, gap: space.md }}>
              <Txt variant="subhead" tone="secondary">
                Bluetooth and some phones delay the sound, so your voice can land late in a take.
                Check each output once: musica plays clicks and listens. On headphones, clap along
                with each click.
              </Txt>
              <Button
                title={
                  checking === 'listening'
                    ? 'Listening… clap with the clicks on headphones'
                    : checking === 'measuring'
                      ? 'Measuring…'
                      : checking
                        ? 'Starting…'
                        : 'Check timing for this output'
                }
                icon="pulse"
                kind="secondary"
                loading={checking === 'starting' || checking === 'measuring'}
                disabled={!!checking}
                onPress={() => void checkTiming()}
              />
              {Object.entries(latencies ?? {}).map(([key, l]) => (
                <View key={key} style={styles.prepared}>
                  <Txt variant="subhead" numberOfLines={1} style={{ flex: 1 }}>
                    {l.label}
                  </Txt>
                  <Txt variant="subhead" tone="tertiary">
                    {l.ms} ms
                  </Txt>
                  <Pressable
                    hitSlop={10}
                    onPress={() => void saveLatency(key, null).then(refreshLatencies)}
                    accessibilityLabel={`Forget the timing for ${l.label}`}
                  >
                    <Ionicons name="close-circle" size={18} color={colors.textTertiary} />
                  </Pressable>
                </View>
              ))}
            </Card>
          </>
        )}

        <Txt variant="caption" tone="secondary" style={styles.label}>
          STORAGE
        </Txt>
        <Card style={{ padding: space.lg, gap: space.md }}>
          <View style={styles.store}>
            <View style={{ flex: 1 }}>
              <Txt variant="callout" style={{ fontWeight: '600' }}>
                Singing model
              </Txt>
              <Txt variant="subhead" tone="secondary">
                {model
                  ? `${STUDIO_MODEL.mb} MB · separates the singer from the music`
                  : 'Not downloaded'}
              </Txt>
            </View>
            {model && (
              <Button
                title="Delete"
                kind="danger"
                onPress={() =>
                  confirm({
                    title: 'Delete the singing model?',
                    message:
                      'Songs you’ve prepared still work. Studio turns off until you download it again.',
                    confirm: 'Delete',
                    destructive: true,
                    onConfirm: async () => {
                      await setStudioMode(false);
                      deleteStudioModel();
                      toast(`Freed ${STUDIO_MODEL.mb} MB`, 'checkmark-circle');
                    },
                  })
                }
                style={{ height: 36, paddingHorizontal: space.lg }}
              />
            )}
          </View>
          <Divider />
          {chordModel && (
            <>
              <View style={styles.store}>
                <View style={{ flex: 1 }}>
                  <Txt variant="callout" style={{ fontWeight: '600' }}>
                    Chord model
                  </Txt>
                  <Txt variant="subhead" tone="secondary">
                    {CHORD_MODEL.mb} MB · works out chords for Guitar mode
                  </Txt>
                </View>
                <Button
                  title="Delete"
                  kind="danger"
                  onPress={() =>
                    confirm({
                      title: 'Delete the chord model?',
                      message:
                        'Chords already worked out stay. New songs get basic chords until you download it again.',
                      confirm: 'Delete',
                      destructive: true,
                      onConfirm: () => {
                        deleteChordModel();
                        setChordModel(false);
                        toast(`Freed ${CHORD_MODEL.mb} MB`, 'checkmark-circle');
                      },
                    })
                  }
                  style={{ height: 36, paddingHorizontal: space.lg }}
                />
              </View>
              <Divider />
            </>
          )}
          <View style={styles.store}>
            <View style={{ flex: 1 }}>
              <Txt variant="callout" style={{ fontWeight: '600' }}>
                Prepared songs
              </Txt>
              <Txt variant="subhead" tone="secondary">
                {prepared.length
                  ? `${plural(prepared.length, 'song')} · ${fmtMb(preparedBytes)}`
                  : 'None yet'}
              </Txt>
            </View>
            {prepared.length > 0 && (
              <Button
                title="Clear"
                kind="secondary"
                onPress={() =>
                  confirm({
                    title: 'Clear prepared songs?',
                    message:
                      'They’re prepared again the next time you sing them. Your recordings stay.',
                    confirm: `Clear · ${fmtMb(preparedBytes)}`,
                    destructive: true,
                    onConfirm: async () => {
                      await clearPrepared();
                      toast(`Freed ${fmtMb(preparedBytes)}`, 'checkmark-circle');
                    },
                  })
                }
                style={{ height: 36, paddingHorizontal: space.lg }}
              />
            )}
          </View>
          {prepared.map((a) => (
            <View key={a.trackId} style={styles.prepared}>
              <Txt variant="subhead" numberOfLines={1} style={{ flex: 1 }}>
                {a.title}
                {a.artist ? ` · ${a.artist}` : ''}
              </Txt>
              <Txt variant="subhead" tone="tertiary">
                {fmtMb(a.size)}
              </Txt>
              <Pressable
                hitSlop={10}
                onPress={() => void unprepareSong(a.trackId)}
                accessibilityLabel={`Remove prepared ${a.title}`}
              >
                <Ionicons name="close-circle" size={18} color={colors.textTertiary} />
              </Pressable>
            </View>
          ))}
        </Card>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: layout.gutter },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
    height: 52,
  },
  icon: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  label: { marginTop: space.xl, marginBottom: space.sm, marginLeft: space.xs },
  tip: { flexDirection: 'row', gap: space.md },
  store: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  prepared: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
});
