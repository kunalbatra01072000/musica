import { Ionicons } from '@expo/vector-icons';
import { FlashList } from '@shopify/flash-list';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';

import { openDb } from '@/db/client';
import { listTracks } from '@/db/repos/library';
import { addToPlaylist } from '@/db/repos/playlists';
import { useQuery } from '@/hooks/useQuery';
import { bumpLibrary } from '@/store/library';
import { toast } from '@/store/toast';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space, type as typeScale } from '@/theme/tokens';
import { TrackItem } from '@/ui/items';
import { Button, EmptyState, IconButton, plural, RowSkeletons } from '@/ui/primitives';

export default function PickSongs() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const pid = Number(id);
  const { colors } = useTheme();
  const { data, loading } = useQuery((db) => listTracks(db, 'title'));
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<number[]>([]);
  const set = useMemo(() => new Set(picked), [picked]);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return data ?? [];
    return (data ?? []).filter((t) =>
      `${t.title} ${t.artist ?? ''} ${t.album ?? ''}`.toLowerCase().includes(s),
    );
  }, [data, q]);

  const toggle = (tid: number) =>
    setPicked((p) => (p.includes(tid) ? p.filter((x) => x !== tid) : [...p, tid]));

  const add = async () => {
    if (!picked.length) return router.back();
    await addToPlaylist(await openDb(), pid, picked);
    bumpLibrary();
    toast(`Added ${plural(picked.length, 'song')}`, 'checkmark-circle');
    router.back();
  };

  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen
        options={{
          title: picked.length ? `${picked.length} selected` : 'Add songs',
          headerRight: () => (
            <Button title="Add" kind="ghost" disabled={!picked.length} onPress={() => void add()} />
          ),
          headerLeft: () => (
            <IconButton name="close" label="Cancel" onPress={() => router.back()} />
          ),
        }}
      />
      <View style={[styles.box, { backgroundColor: colors.fill }]}>
        <Ionicons name="search" size={17} color={colors.textSecondary} />
        <TextInput
          value={q}
          onChangeText={setQ}
          placeholder="Filter"
          placeholderTextColor={colors.textTertiary}
          style={[typeScale.body, { flex: 1, color: colors.text, paddingVertical: 0 }]}
          autoCorrect={false}
        />
      </View>
      {loading ? (
        <RowSkeletons />
      ) : !shown.length ? (
        <EmptyState icon="search" title="No songs" />
      ) : (
        <FlashList
          data={shown}
          extraData={set}
          keyExtractor={(t) => String(t.id)}
          keyboardDismissMode="on-drag"
          contentContainerStyle={{ paddingBottom: 60 }}
          renderItem={({ item }) => (
            <TrackItem
              track={item}
              selecting
              selected={set.has(item.id)}
              onPress={() => toggle(item.id)}
            />
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    margin: layout.gutter,
    marginBottom: space.sm,
    paddingHorizontal: space.md,
    height: 42,
    borderRadius: radius.lg,
  },
});
