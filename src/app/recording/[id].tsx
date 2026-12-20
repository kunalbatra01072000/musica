import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, TextInput, View } from 'react-native';

import { getRecording, type StudioMixSettings } from '@/db/repos/studio';
import { useQuery } from '@/hooks/useQuery';
import { playTracks } from '@/player/engine';
import { useCurrentTrack, usePlayer } from '@/player/store';
import {
  fmtDate,
  recordingAsTrack,
  remixRecording,
  removeRecording,
  renameRecording,
  shareRecording,
} from '@/studio/recordings';
import { stars } from '@/studio/scoring';
import { MixSheet } from '@/studio/ui/MixSheet';
import { toast } from '@/store/toast';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space, type as typeScale } from '@/theme/tokens';
import { Artwork, Button, Card, EmptyState, fmtTime, Txt } from '@/ui/primitives';
import { PageHeader, useBottomPad } from '@/ui/Screen';
import { confirm } from '@/ui/sheets';
import { Slider } from '@/ui/Slider';

/** Timing tweak range, ms either way. */
const NUDGE = 300;

export default function RecordingScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const recId = Number(id);
  const { colors } = useTheme();
  const pad = useBottomPad();
  const { data: r, loading } = useQuery((db) => getRecording(db, recId), [recId]);
  const current = useCurrentTrack();
  const playing = usePlayer((s) => s.playing);
  const [title, setTitle] = useState('');
  const [mix, setMix] = useState<StudioMixSettings | null>(null);
  const [nudge, setNudge] = useState(0);
  const [mixOpen, setMixOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // Start editing from the saved values (again whenever they change, e.g. after Apply).
  const savedKey = r ? `${r.id}|${r.title}|${JSON.stringify(r.mix)}|${r.nudgeMs}` : '';
  const [seenKey, setSeenKey] = useState('');
  if (r && savedKey !== seenKey) {
    setSeenKey(savedKey);
    setTitle(r.title);
    setMix(r.mix);
    setNudge(r.nudgeMs);
  }

  if (!loading && !r)
    return <EmptyState icon="mic-off-outline" title="Recording not found" style={{ flex: 1 }} />;
  if (!r || !mix) return <View style={{ flex: 1 }} />;

  const isCurrent = current?.id === -r.id;
  const changed = JSON.stringify(mix) !== JSON.stringify(r.mix) || nudge !== r.nudgeMs;

  const apply = async () => {
    setBusy(true);
    try {
      await remixRecording(r.id, mix, nudge);
      toast('Re-mixed', 'checkmark-circle');
    } catch (e) {
      toast(String((e as Error)?.message ?? e), 'alert-circle');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: pad }} keyboardShouldPersistTaps="handled">
      <PageHeader title="Recording" />
      <View style={styles.body}>
        <View style={styles.hero}>
          <Artwork uri={r.artwork} size={180} seed={r.title} icon="mic" rounded={radius.xl} />
          <TextInput
            value={title}
            onChangeText={setTitle}
            onEndEditing={() => {
              if (title.trim() && title !== r.title) void renameRecording(r.id, title);
            }}
            style={[typeScale.title, styles.title, { color: colors.text }]}
            accessibilityLabel="Recording name"
            returnKeyType="done"
          />
          <Txt variant="subhead" tone="secondary">
            {[r.artist, fmtDate(r.createdAt), fmtTime(r.duration)].filter(Boolean).join(' · ')}
          </Txt>
          {r.score !== null && (
            <View style={{ flexDirection: 'row', gap: 3, alignItems: 'center' }}>
              {Array.from({ length: 5 }, (_, i) => (
                <Ionicons
                  key={i}
                  name={i < stars(r.score!) ? 'star' : 'star-outline'}
                  size={18}
                  color="#FFB800"
                />
              ))}
              <Txt variant="subhead" tone="secondary" style={{ marginLeft: 6 }}>
                Score {r.score}
              </Txt>
            </View>
          )}
        </View>

        <View style={styles.row}>
          <Button
            title={isCurrent && playing ? 'Playing' : 'Play'}
            icon={isCurrent && playing ? 'musical-note' : 'play'}
            disabled={!r.mixPath || busy}
            onPress={() => void playTracks([recordingAsTrack(r)], 0, { context: 'My recordings' })}
            style={{ flex: 1 }}
          />
          <Button
            title="Share"
            icon="share-outline"
            kind="secondary"
            disabled={!r.mixPath || busy}
            onPress={() =>
              void shareRecording(r).catch((e) =>
                toast(String((e as Error)?.message ?? e), 'alert-circle'),
              )
            }
            style={{ flex: 1 }}
          />
        </View>

        <Txt variant="caption" tone="secondary" style={styles.label}>
          RE-MIX
        </Txt>
        <Card style={styles.card}>
          <Button
            title="Levels & effects"
            icon="options"
            kind="secondary"
            disabled={busy}
            onPress={() => setMixOpen(true)}
          />
          <View style={{ gap: 2 }}>
            <View style={styles.nudgeRow}>
              <Txt variant="callout" style={{ flex: 1 }}>
                Voice timing
              </Txt>
              <Txt variant="subhead" tone="tertiary">
                {nudge === 0
                  ? 'As recorded'
                  : `${Math.abs(nudge)} ms ${nudge > 0 ? 'earlier' : 'later'}`}
              </Txt>
            </View>
            <Txt variant="caption" tone="tertiary" style={{ letterSpacing: 0 }}>
              If your voice sounds behind the music, move it earlier.
            </Txt>
            <Slider
              value={(nudge + NUDGE) / (2 * NUDGE)}
              onChange={(v) => setNudge(Math.round((v * 2 * NUDGE - NUDGE) / 10) * 10)}
              accessibilityLabel="Voice timing"
            />
          </View>
          <Button
            title={busy ? 'Mixing…' : 'Apply'}
            icon="checkmark"
            loading={busy}
            disabled={!changed}
            onPress={() => void apply()}
          />
        </Card>

        <View style={[styles.row, { marginTop: space.xl }]}>
          {r.trackId !== null && (
            <Button
              title="Sing again"
              icon="mic"
              kind="secondary"
              onPress={() => router.push(`/sing/${r.trackId}`)}
              style={{ flex: 1 }}
            />
          )}
          <Button
            title="Delete"
            icon="trash-outline"
            kind="danger"
            onPress={() =>
              confirm({
                title: 'Delete this recording?',
                message: 'Your voice and the mix are removed from this phone.',
                confirm: 'Delete',
                destructive: true,
                onConfirm: async () => {
                  await removeRecording(r);
                  router.back();
                },
              })
            }
            style={{ flex: 1 }}
          />
        </View>
      </View>
      <MixSheet
        visible={mixOpen}
        onClose={() => setMixOpen(false)}
        mix={mix}
        onChange={setMix}
        monitor={null}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: layout.gutter },
  hero: { alignItems: 'center', gap: space.sm, marginBottom: space.xl },
  title: { textAlign: 'center', alignSelf: 'stretch', paddingVertical: 4 },
  row: { flexDirection: 'row', gap: space.md },
  label: { marginTop: space.xl, marginBottom: space.sm, marginLeft: space.xs },
  card: { padding: space.lg, gap: space.lg },
  nudgeRow: { flexDirection: 'row', alignItems: 'center' },
});
