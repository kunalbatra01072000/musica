import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { Pressable, StyleSheet, Switch, View } from 'react-native';

import { useAutoplayed } from '../../radio/start';
import { toast } from '../../store/toast';
import { radius, space } from '../../theme/tokens';
import { Artwork, plural, Txt } from '../../ui/primitives';
import { ReorderableList } from '../../ui/Reorderable';
import {
  addToQueue,
  clearUpcoming,
  jumpTo,
  moveInQueue,
  removeFromQueue,
  setAutoplay,
} from '../engine';
import { usePlayer } from '../store';

const HISTORY_SHOWN = 30;

/** Clears what's coming up (the playing song keeps playing), with Undo. */
function clearWithUndo() {
  const removed = clearUpcoming();
  if (!removed.length) return;
  toast(`Cleared ${plural(removed.length, 'song')}`, 'trash-outline', {
    label: 'Undo',
    onPress: () => addToQueue(removed),
  });
}

const ROW = 60;
const MAX_SHOWN = 150;

export function QueuePanel() {
  const queue = usePlayer((s) => s.queue);
  const index = usePlayer((s) => s.index);
  const context = usePlayer((s) => s.context);
  const autoplay = usePlayer((s) => s.autoplay);
  const autoplayed = useAutoplayed((s) => s.ids);
  const [showHistory, setShowHistory] = useState(false);
  const history = queue.slice(Math.max(0, index - HISTORY_SHOWN), index).map((t, i, all) => ({
    t,
    qi: index - all.length + i,
  }));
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
        <View>
          {history.length > 0 && (
            <View style={styles.history}>
              <Pressable
                onPress={() => setShowHistory((v) => !v)}
                style={styles.historyToggle}
                accessibilityRole="button"
                accessibilityState={{ expanded: showHistory }}
              >
                <Ionicons name="time-outline" size={16} color="rgba(255,255,255,0.7)" />
                <Txt variant="subhead" tone="white" style={{ opacity: 0.7, flex: 1 }}>
                  Played before · {index}
                </Txt>
                <Ionicons
                  name={showHistory ? 'chevron-up' : 'chevron-down'}
                  size={16}
                  color="rgba(255,255,255,0.7)"
                />
              </Pressable>
              {showHistory &&
                history.map(({ t, qi }) => (
                  <Pressable
                    key={`h${qi}`}
                    style={[styles.row, { opacity: 0.6 }]}
                    onPress={() => void jumpTo(qi)}
                    accessibilityRole="button"
                    accessibilityLabel={`Play ${t.title} again`}
                  >
                    <Artwork uri={t.artwork} size={42} seed={t.album ?? t.title} />
                    <View style={{ flex: 1 }}>
                      <Txt
                        variant="callout"
                        tone="white"
                        numberOfLines={1}
                        style={{ fontWeight: '600' }}
                      >
                        {t.title}
                      </Txt>
                      <Txt
                        variant="subhead"
                        tone="white"
                        numberOfLines={1}
                        style={{ opacity: 0.6 }}
                      >
                        {t.artist}
                      </Txt>
                    </View>
                  </Pressable>
                ))}
            </View>
          )}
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
              <Pressable
                onPress={clearWithUndo}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="Clear up next"
              >
                <Txt variant="callout" tone="white" style={{ opacity: 0.7 }}>
                  Clear
                </Txt>
              </Pressable>
            )}
          </View>
        </View>
      }
      footer={
        <View style={{ paddingBottom: space.xl }}>
          {upcoming.length === 0 && (
            <Txt
              variant="callout"
              tone="white"
              style={{ opacity: 0.6, paddingHorizontal: space.xl }}
            >
              {autoplay ? 'Nothing queued: similar songs follow' : 'Nothing queued'}
            </Txt>
          )}
          <View style={styles.autoplay}>
            <Ionicons name="infinite" size={18} color="#fff" />
            <View style={{ flex: 1 }}>
              <Txt variant="callout" tone="white" style={{ fontWeight: '600' }}>
                Autoplay
              </Txt>
              <Txt variant="caption" tone="white" style={{ opacity: 0.6 }}>
                When the queue ends, keep playing songs like these
              </Txt>
            </View>
            <Switch
              value={autoplay}
              onValueChange={setAutoplay}
              accessibilityLabel="Autoplay"
              trackColor={{ true: 'rgba(255,255,255,0.6)', false: 'rgba(255,255,255,0.2)' }}
              thumbColor="#fff"
            />
          </View>
        </View>
      }
      renderItem={({ t, qi }) => (
        <Pressable style={styles.row} onPress={() => void jumpTo(qi)}>
          <Artwork uri={t.artwork} size={42} seed={t.album ?? t.title} />
          <View style={{ flex: 1 }}>
            <Txt variant="callout" tone="white" numberOfLines={1} style={{ fontWeight: '600' }}>
              {t.title}
            </Txt>
            <Txt variant="subhead" tone="white" numberOfLines={1} style={{ opacity: 0.6 }}>
              {autoplayed.has(t.id) ? `Autoplay · ${t.artist ?? ''}` : t.artist}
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
  history: { paddingBottom: space.sm },
  historyToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: space.xl,
    paddingVertical: space.sm,
  },
  autoplay: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    marginHorizontal: space.xl,
    marginTop: space.lg,
    padding: space.md,
    borderRadius: radius.lg,
    backgroundColor: 'rgba(255,255,255,0.1)',
  },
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
