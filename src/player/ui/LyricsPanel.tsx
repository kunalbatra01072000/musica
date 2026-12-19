import { useEffect, useMemo, useRef } from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import type { TrackRow } from '../../db/repos/library';
import { getLyrics } from '../../db/repos/lyrics';
import { useQuery } from '../../hooks/useQuery';
import { attachLyrics } from '../../import/sources';
import { generateLyricsFlow } from '../../lyrics/generateFlow';
import { activeLineIndex, type LyricLine, parseLyrics } from '../../lyrics/lrc';
import { space } from '../../theme/tokens';
import { Button, IconButton, Txt } from '../../ui/primitives';
import { seek } from '../engine';
import { usePlayer } from '../store';

const LINE_H = 60;

export function LyricsPanel({ track, onEdit }: { track: TrackRow; onEdit: () => void }) {
  const trackId = track.id;
  const { data, loading } = useQuery((db) => getLyrics(db, trackId), [trackId]);
  const parsed = useMemo(() => (data ? parseLyrics(data.content) : null), [data]);
  if (loading) return <View style={{ flex: 1 }} />;
  if (!parsed || (!parsed.synced && !parsed.text)) {
    return (
      <View style={styles.empty}>
        <Txt variant="headline" tone="white">
          No lyrics
        </Txt>
        <View style={{ gap: space.sm, alignSelf: 'stretch', paddingHorizontal: space.xxxl }}>
          <Button title="Find or generate" icon="mic-outline" kind="secondary" onPress={() => void generateLyricsFlow(track)} />
          <Button title="Write & sync" icon="create-outline" kind="secondary" onPress={onEdit} />
          <Button
            title="Add .lrc file"
            icon="document-text-outline"
            kind="ghost"
            onPress={() => void attachLyrics(trackId)}
          />
        </View>
      </View>
    );
  }
  return (
    <View style={{ flex: 1 }}>
      {parsed.synced ? (
        <SyncedLyrics lines={parsed.lines} />
      ) : (
        <ScrollView contentContainerStyle={{ padding: space.xl }} showsVerticalScrollIndicator={false}>
          <Txt variant="title" tone="white" style={{ lineHeight: 34, opacity: 0.92 }}>
            {parsed.text}
          </Txt>
        </ScrollView>
      )}
      <View style={styles.edit} pointerEvents="box-none">
        <IconButton
          name="create-outline"
          label={parsed.synced ? 'Edit lyrics' : 'Sync lyrics'}
          color="#fff"
          filled
          onPress={onEdit}
        />
      </View>
    </View>
  );
}

function SyncedLyrics({ lines }: { lines: LyricLine[] }) {
  const position = usePlayer((s) => s.position);
  const active = activeLineIndex(lines, position + 0.25);
  const list = useRef<FlatList<LyricLine>>(null);
  const userScrolledAt = useRef(0);

  useEffect(() => {
    // Pause auto-follow for a few seconds after the user scrolls.
    if (active < 0 || Date.now() - userScrolledAt.current < 4000) return;
    list.current?.scrollToIndex({ index: active, viewPosition: 0.3, animated: true });
  }, [active]);

  return (
    <FlatList
      ref={list}
      data={lines}
      keyExtractor={(l, i) => `${i}-${l.time}`}
      getItemLayout={(_, index) => ({ length: LINE_H, offset: LINE_H * index, index })}
      onScrollBeginDrag={() => (userScrolledAt.current = Date.now())}
      showsVerticalScrollIndicator={false}
      contentContainerStyle={{ paddingVertical: 160, paddingHorizontal: space.xl }}
      renderItem={({ item, index }) => {
        const isActive = index === active;
        return (
          <Pressable
            onPress={() => void seek(item.time)}
            style={styles.line}
            accessibilityRole="button"
          >
            <Txt
              variant="title"
              tone="white"
              numberOfLines={2}
              style={{ opacity: isActive ? 1 : index < active ? 0.32 : 0.5 }}
            >
              {item.text || '♪'}
            </Txt>
          </Pressable>
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.lg },
  line: { height: LINE_H, justifyContent: 'center' },
  edit: { position: 'absolute', right: space.lg, top: 0 },
});
