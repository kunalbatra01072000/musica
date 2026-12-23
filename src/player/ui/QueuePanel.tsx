import { Ionicons } from '@expo/vector-icons';
import { Pressable, StyleSheet, View } from 'react-native';

import { space } from '../../theme/tokens';
import { Artwork, Txt } from '../../ui/primitives';
import { ReorderableList } from '../../ui/Reorderable';
import { clearQueue, jumpTo, moveInQueue, removeFromQueue } from '../engine';
import { usePlayer } from '../store';

const ROW = 60;
const MAX_SHOWN = 150;

export function QueuePanel() {
  const queue = usePlayer((s) => s.queue);
  const index = usePlayer((s) => s.index);
  const context = usePlayer((s) => s.context);
  // Keys stay put when songs are removed or moved (the song, plus which repeat of it this is),
  // so only the changed row animates instead of the whole list re-rendering.
  const seen = new Map<number, number>();
  const upcoming = queue.slice(index + 1, index + 1 + MAX_SHOWN).map((t, i) => {
    const n = seen.get(t.id) ?? 0;
    seen.set(t.id, n + 1);
    return { t, qi: index + 1 + i, key: `${t.id}:${n}` };
  });

  return (
    <ReorderableList
      items={upcoming}
      keyOf={(x) => x.key}
      rowHeight={ROW}
      handleColor="rgba(255,255,255,0.5)"
      onReorder={(from, to) => moveInQueue(index + 1 + from, index + 1 + to)}
      header={
        <View style={styles.header}>
          <View style={{ flex: 1 }}>
            <Txt variant="headline" tone="white">
              Up next
            </Txt>
            {context && (
              <Txt variant="subhead" tone="white" style={{ opacity: 0.6 }} numberOfLines={1}>
                From {context}
              </Txt>
            )}
          </View>
          {upcoming.length > 0 && (
            <Pressable onPress={clearQueue} hitSlop={10} accessibilityRole="button">
              <Txt variant="callout" tone="white" style={{ opacity: 0.7 }}>
                Clear
              </Txt>
            </Pressable>
          )}
        </View>
      }
      footer={
        upcoming.length === 0 ? (
          <Txt variant="callout" tone="white" style={{ opacity: 0.6, paddingHorizontal: space.xl }}>
            Nothing queued
          </Txt>
        ) : (
          <View style={{ height: space.xl }} />
        )
      }
      renderItem={({ t, qi }) => (
        <Pressable style={styles.row} onPress={() => void jumpTo(qi)}>
          <Artwork uri={t.artwork} size={42} seed={t.album ?? t.title} />
          <View style={{ flex: 1 }}>
            <Txt variant="callout" tone="white" numberOfLines={1} style={{ fontWeight: '600' }}>
              {t.title}
            </Txt>
            <Txt variant="subhead" tone="white" numberOfLines={1} style={{ opacity: 0.6 }}>
              {t.artist}
            </Txt>
          </View>
          <Pressable
            onPress={() => removeFromQueue(qi)}
            hitSlop={8}
            accessibilityLabel="Remove from queue"
          >
            <Ionicons name="remove-circle-outline" size={20} color="rgba(255,255,255,0.5)" />
          </Pressable>
        </Pressable>
      )}
    />
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: space.xl,
    paddingBottom: space.md,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingLeft: space.xl,
    height: ROW,
  },
});
