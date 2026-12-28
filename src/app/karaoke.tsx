import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { listRecordings, listStudioAssets } from '@/db/repos/studio';
import { guitarAvailable } from '@/guitar/model';
import { useQuery } from '@/hooks/useQuery';
import { enableStudio } from '@/studio/enable';
import { useStudio } from '@/studio/model';
import { unprepareSong, usePrepare, usePrepareEta, type QueuedSong } from '@/studio/prepare';
import { cancelQueued } from '@/studio/queue';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space } from '@/theme/tokens';
import { Artwork, EmptyState, IconButton, plural, Txt } from '@/ui/primitives';
import { PageHeader, useBottomPad } from '@/ui/Screen';
import { confirm, showActions } from '@/ui/sheets';

const STAGE = {
  separate: 'Separating the singer',
  melody: 'Finding the melody',
  words: 'Timing the words',
} as const;

/** Karaoke: songs getting ready (in the background), songs ready to sing, and your recordings. */
export default function Karaoke() {
  const pad = useBottomPad();
  const { colors } = useTheme();
  const current = usePrepare((s) => s.current);
  const stage = usePrepare((s) => s.stage);
  const progress = usePrepare((s) => s.progress);
  const queue = usePrepare((s) => s.queue);
  const timingId = usePrepare((s) => s.timingId);
  const studioOn = useStudio((s) => s.enabled);
  const eta = usePrepareEta();
  const { data: ready } = useQuery((db) => listStudioAssets(db));
  const { data: recs } = useQuery((db) => listRecordings(db));
  const busy = current || queue.length > 0;

  const readyActions = (r: { trackId: number; title: string }) =>
    showActions({
      title: r.title,
      actions: [
        { label: 'Sing', icon: 'mic-outline', onPress: () => router.push(`/sing/${r.trackId}`) },
        ...(guitarAvailable()
          ? [
              {
                label: 'Play guitar',
                icon: 'musical-notes-outline' as const,
                onPress: () => router.push(`/guitar/${r.trackId}`),
              },
            ]
          : []),
        {
          label: 'Remove karaoke version',
          icon: 'trash-outline',
          destructive: true,
          onPress: () =>
            confirm({
              title: 'Remove the karaoke version?',
              message: 'Frees its space. The song stays in your library; it can be prepared again.',
              confirm: 'Remove',
              destructive: true,
              onConfirm: () => void unprepareSong(r.trackId),
            }),
        },
      ],
    });

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: pad }}>
      <PageHeader
        title="Karaoke"
        subtitle={ready ? `${plural(ready.length, 'song')} ready to sing` : undefined}
      />

      <Pressable
        onPress={() => router.push('/recordings')}
        style={({ pressed }) => [
          styles.recRow,
          { backgroundColor: pressed ? colors.fill : colors.elevated },
        ]}
        accessibilityRole="button"
      >
        <View style={[styles.recIcon, { backgroundColor: '#FF3B30' }]}>
          <Ionicons name="mic" size={20} color="#fff" />
        </View>
        <Txt variant="body" style={{ flex: 1, fontWeight: '600' }}>
          My recordings
        </Txt>
        <Txt variant="subhead" tone="secondary">
          {recs?.length ?? 0}
        </Txt>
        <Ionicons name="chevron-forward" size={18} color={colors.textTertiary} />
      </Pressable>

      {busy && (
        <>
          <Txt variant="caption" tone="secondary" style={styles.label}>
            GETTING READY
          </Txt>
          {current && (
            <QueueRow
              song={current}
              detail={[stage ? STAGE[stage] : 'Starting', `${Math.round(progress * 100)}%`, eta]
                .filter(Boolean)
                .join(' · ')}
              progress={progress}
              onCancel={() => void cancelQueued(current.trackId)}
            />
          )}
          {queue.map((q, i) => (
            <QueueRow
              key={q.trackId}
              song={q}
              detail={i === 0 && !current ? 'Starting' : 'Waiting its turn'}
              onCancel={() => void cancelQueued(q.trackId)}
            />
          ))}
          <Txt variant="subhead" tone="secondary" style={styles.note}>
            Keep listening: musica lets you know when each song is ready. It works while musica is
            open or playing music.
          </Txt>
        </>
      )}

      <Txt variant="caption" tone="secondary" style={styles.label}>
        READY TO SING
      </Txt>
      {ready && !ready.length ? (
        studioOn ? (
          <EmptyState
            icon="mic-outline"
            title="Nothing ready to sing yet"
            message="Tap the mic under a song in the player to get it ready."
            style={{ marginTop: 24 }}
          />
        ) : (
          <EmptyState
            icon="mic-outline"
            title="Studio mode is off"
            message="Turn it on to get songs ready for karaoke: the singer is removed on this phone."
            action={{ label: 'Turn on Studio', icon: 'mic', onPress: enableStudio }}
            style={{ marginTop: 24 }}
          />
        )
      ) : (
        (ready ?? []).map((r) => (
          <Pressable
            key={r.trackId}
            onPress={() => router.push(`/sing/${r.trackId}`)}
            onLongPress={() => readyActions(r)}
            style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.fill }]}
          >
            <Artwork uri={r.artwork} size={52} seed={r.title} />
            <View style={{ flex: 1, gap: 2 }}>
              <Txt variant="body" numberOfLines={1} style={{ fontWeight: '600' }}>
                {r.title}
              </Txt>
              <Txt variant="subhead" tone="secondary" numberOfLines={1}>
                {timingId === r.trackId ? 'Timing the words…' : (r.artist ?? 'Unknown artist')}
              </Txt>
            </View>
            <IconButton name="ellipsis-horizontal" label="More" onPress={() => readyActions(r)} />
            <View style={[styles.sing, { backgroundColor: colors.accentSoft }]}>
              <Ionicons name="mic" size={18} color={colors.accent} />
            </View>
          </Pressable>
        ))
      )}
    </ScrollView>
  );
}

function QueueRow({
  song,
  detail,
  progress,
  onCancel,
}: {
  song: QueuedSong;
  detail: string;
  progress?: number;
  onCancel: () => void;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.row}>
      <Artwork uri={song.artwork} size={52} seed={song.title} />
      <View style={{ flex: 1, gap: 4 }}>
        <Txt variant="body" numberOfLines={1} style={{ fontWeight: '600' }}>
          {song.title}
        </Txt>
        <Txt variant="subhead" tone="secondary" numberOfLines={1}>
          {detail}
        </Txt>
        {progress !== undefined && (
          <View style={[styles.bar, { backgroundColor: colors.fill }]}>
            <View
              style={[
                styles.fill,
                { width: `${Math.max(3, progress * 100)}%`, backgroundColor: colors.accent },
              ]}
            />
          </View>
        )}
      </View>
      <IconButton name="close" label={`Stop getting ${song.title} ready`} onPress={onCancel} />
    </View>
  );
}

const styles = StyleSheet.create({
  label: { marginTop: space.xl, marginBottom: space.sm, marginLeft: layout.gutter + space.xs },
  note: { marginHorizontal: layout.gutter, marginTop: space.xs, letterSpacing: 0 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: layout.gutter,
    paddingVertical: space.sm,
  },
  recRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    marginHorizontal: layout.gutter,
    padding: space.md,
    borderRadius: radius.lg,
  },
  recIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sing: {
    width: 34,
    height: 34,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bar: { height: 4, borderRadius: 2, overflow: 'hidden', marginTop: 2 },
  fill: { height: 4, borderRadius: 2 },
});
