import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { listRecordings, type Recording } from '@/db/repos/studio';
import { useQuery } from '@/hooks/useQuery';
import { playTracks } from '@/player/engine';
import { useCurrentTrack } from '@/player/store';
import { fmtDate, recordingAsTrack } from '@/studio/recordings';
import { stars } from '@/studio/scoring';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space } from '@/theme/tokens';
import { Artwork, Button, EmptyState, fmtTime, plural, Txt } from '@/ui/primitives';
import { PageHeader, useBottomPad } from '@/ui/Screen';

/** My recordings: every saved karaoke take, newest first. */
export default function Recordings() {
  const pad = useBottomPad();
  const { colors } = useTheme();
  const current = useCurrentTrack();
  const { data: list } = useQuery((db) => listRecordings(db));
  const playable = (list ?? []).filter((r) => r.mixPath);
  const play = (i: number, shuffle = false) =>
    void playTracks(playable.map(recordingAsTrack), i, { shuffle, context: 'My recordings' });

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: pad }}>
      <PageHeader
        title="My recordings"
        subtitle={list ? plural(list.length, 'recording') : undefined}
      />
      {list && !list.length ? (
        <EmptyState
          icon="mic-outline"
          title="Nothing recorded yet"
          action={{
            label: 'How to sing',
            icon: 'help-circle-outline',
            onPress: () => router.push('/studio'),
          }}
          style={{ marginTop: 60 }}
        />
      ) : (
        <>
          {playable.length > 0 && (
            <View style={styles.actions}>
              <Button title="Play" icon="play" onPress={() => play(0)} style={{ flex: 1 }} />
              <Button
                title="Shuffle"
                icon="shuffle"
                kind="secondary"
                onPress={() => play(0, true)}
                style={{ flex: 1 }}
              />
            </View>
          )}
          {(list ?? []).map((r: Recording) => {
            const active = current?.id === -r.id;
            return (
              <Pressable
                key={r.id}
                onPress={() => router.push(`/recording/${r.id}`)}
                style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.fill }]}
              >
                <Artwork uri={r.artwork} size={52} seed={r.title} icon="mic" />
                <View style={{ flex: 1, gap: 2 }}>
                  <Txt
                    variant="body"
                    numberOfLines={1}
                    style={{ fontWeight: '600', ...(active ? { color: colors.accent } : null) }}
                  >
                    {r.title}
                  </Txt>
                  <Txt variant="subhead" tone="secondary" numberOfLines={1}>
                    {[
                      r.artist,
                      r.layers > 1 ? `${r.layers} voices` : null,
                      fmtDate(r.createdAt),
                      fmtTime(r.duration),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Txt>
                </View>
                {r.score !== null && (
                  <View style={styles.score}>
                    <Ionicons name="star" size={12} color="#FFB800" />
                    <Txt variant="subhead" tone="secondary">
                      {stars(r.score)}
                    </Txt>
                  </View>
                )}
                {r.mixPath && (
                  <Pressable
                    hitSlop={8}
                    onPress={() => play(playable.findIndex((p) => p.id === r.id))}
                    accessibilityLabel={`Play ${r.title}`}
                    style={[styles.play, { backgroundColor: colors.accentSoft }]}
                  >
                    <Ionicons
                      name="play"
                      size={16}
                      color={colors.accent}
                      style={{ marginLeft: 2 }}
                    />
                  </Pressable>
                )}
              </Pressable>
            );
          })}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  actions: {
    flexDirection: 'row',
    gap: space.md,
    paddingHorizontal: layout.gutter,
    marginBottom: space.md,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: layout.gutter,
    paddingVertical: space.sm,
  },
  score: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  play: {
    width: 34,
    height: 34,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
