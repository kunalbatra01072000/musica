import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';

import { openDb } from '@/db/client';
import { countRules } from '@/db/repos/library';
import { createPlaylist, getPlaylist, parseRules, updatePlaylist } from '@/db/repos/playlists';
import { type RuleGroup, type SmartRules, type SortField, validateRules } from '@/playlists/rules';
import { defaultRule, RulesEditor } from '@/playlists/ui/RulesEditor';
import { bumpLibrary } from '@/store/library';
import { toast } from '@/store/toast';
import { layout, space } from '@/theme/tokens';
import { Field } from '@/ui/Field';
import { Button, Chip, IconButton, plural, Txt } from '@/ui/primitives';
import { SheetHost, showActions } from '@/ui/sheets';
import { ToastHost } from '@/ui/ToastHost';

const SORTS: { key: SortField; label: string }[] = [
  { key: 'random', label: 'Random' },
  { key: 'title', label: 'Title' },
  { key: 'artist', label: 'Artist' },
  { key: 'album', label: 'Album' },
  { key: 'year', label: 'Year' },
  { key: 'addedAt', label: 'Date added' },
  { key: 'lastPlayedAt', label: 'Last played' },
  { key: 'playCount', label: 'Plays' },
  { key: 'duration', label: 'Length' },
];

export default function SmartEditor() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const isNew = id === 'new';
  const pid = isNew ? null : Number(id);
  const [name, setName] = useState('');
  const [root, setRoot] = useState<RuleGroup>({ match: 'all', rules: [defaultRule()] });
  const [sort, setSort] = useState<SmartRules['sort']>({ field: 'random', dir: 'asc' });
  const [limit, setLimit] = useState('');
  const [count, setCount] = useState<number | null>(null);

  useEffect(() => {
    if (!pid) return;
    void openDb()
      .then((db) => getPlaylist(db, pid))
      .then((p) => {
        const r = parseRules(p?.rules ?? null);
        if (!p || !r) return;
        setName(p.name);
        // Nested groups are kept and edited as they are (never dropped).
        setRoot(r.root);
        setSort(r.sort ?? { field: 'random', dir: 'asc' });
        setLimit(r.limit ? String(r.limit) : '');
      });
  }, [pid]);

  const smart: SmartRules = {
    root,
    sort,
    limit: parseInt(limit, 10) > 0 ? parseInt(limit, 10) : undefined,
  };
  const error = validateRules(smart);
  const key = JSON.stringify(smart);

  useEffect(() => {
    if (error) return;
    const t = setTimeout(() => {
      void openDb()
        .then((db) => countRules(db, JSON.parse(key) as SmartRules))
        .then(setCount)
        .catch(() => setCount(null));
    }, 200);
    return () => clearTimeout(t);
  }, [key, error]);
  const shownCount = error ? null : count;

  const save = async () => {
    if (error) return;
    const db = await openDb();
    const title = name.trim() || 'Smart playlist';
    if (pid) await updatePlaylist(db, pid, { name: title, rules: smart });
    else {
      const newId = await createPlaylist(db, title, 'smart', smart);
      router.back();
      router.push(`/playlist/${newId}`);
      bumpLibrary();
      toast('Smart playlist created', 'sparkles');
      return;
    }
    bumpLibrary();
    router.back();
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1 }}
    >
      <Stack.Screen
        options={{
          title: isNew ? 'Smart playlist' : 'Edit rules',
          headerRight: () => (
            <Button title="Save" kind="ghost" disabled={!!error} onPress={() => void save()} />
          ),
          headerLeft: () => (
            <IconButton name="close" label="Cancel" onPress={() => router.back()} />
          ),
        }}
      />
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <Field label="Name" value={name} onChangeText={setName} placeholder="Smart playlist" />

        <RulesEditor group={root} onChange={setRoot} />

        <View style={styles.matchRow}>
          <Txt variant="callout" tone="secondary">
            Order
          </Txt>
          <Chip
            label={
              sort?.field === 'mood'
                ? 'Best mood fit'
                : (SORTS.find((s) => s.key === sort?.field)?.label ?? 'Random')
            }
            icon="swap-vertical"
            onPress={() =>
              showActions({
                title: 'Order by',
                actions: SORTS.map((s) => ({
                  label: s.label,
                  icon: 'swap-vertical',
                  selected: sort?.field === s.key,
                  onPress: () => setSort({ field: s.key, dir: sort?.dir ?? 'asc' }),
                })),
              })
            }
          />
          {sort?.field !== 'random' && sort?.field !== 'mood' && (
            <Chip
              label={sort?.dir === 'desc' ? 'Descending' : 'Ascending'}
              onPress={() =>
                setSort({ field: sort!.field, dir: sort?.dir === 'desc' ? 'asc' : 'desc' })
              }
            />
          )}
        </View>
        <Field
          label="Limit"
          value={limit}
          onChangeText={setLimit}
          keyboardType="number-pad"
          placeholder="No limit"
        />

        <Txt
          variant="callout"
          tone={error ? 'danger' : 'accent'}
          style={{ textAlign: 'center', marginTop: space.sm }}
        >
          {error
            ? 'Finish the rules'
            : shownCount === null
              ? ' '
              : `${plural(shownCount, 'song')} match`}
        </Txt>
      </ScrollView>
      <SheetHost />
      <ToastHost />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  body: { padding: layout.gutter, gap: space.lg, paddingBottom: 80 },
  matchRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
});
