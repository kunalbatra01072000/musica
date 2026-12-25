import { Ionicons } from '@expo/vector-icons';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';

import { openDb } from '@/db/client';
import { MOODS } from '@/mood/moods';
import { countRules } from '@/db/repos/library';
import { createPlaylist, getPlaylist, parseRules, updatePlaylist } from '@/db/repos/playlists';
import {
  FIELD_KIND,
  FIELD_LABEL,
  OP_LABEL,
  OPS_BY_KIND,
  type Rule,
  type RuleField,
  type SmartRules,
  type SortField,
  validateRules,
} from '@/playlists/rules';
import {
  decadePresets,
  hasSuggestions,
  type Preset,
  PRESETS,
  type SuggestField,
  valueSuggestions,
} from '@/playlists/suggest';
import { useQuery } from '@/hooks/useQuery';
import { genreIcon } from '@/ui/tagIcons';
import { bumpLibrary } from '@/store/library';
import { toast } from '@/store/toast';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space, type as typeScale } from '@/theme/tokens';
import { Field } from '@/ui/Field';
import { Button, Card, Chip, type IconName, IconButton, plural, Txt } from '@/ui/primitives';
import { SheetHost, showActions } from '@/ui/sheets';
import { ToastHost } from '@/ui/ToastHost';

const FIELDS = Object.keys(FIELD_LABEL) as RuleField[];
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

const defaultRule = (field: RuleField = 'genre'): Rule => {
  const kind = FIELD_KIND[field];
  return {
    field,
    op: OPS_BY_KIND[kind][0]!,
    value:
      kind === 'date'
        ? 30
        : kind === 'number'
          ? 0
          : kind === 'bool'
            ? undefined
            : kind === 'mood'
              ? MOODS[0]!.id
              : '',
  };
};

export default function SmartEditor() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const isNew = id === 'new';
  const pid = isNew ? null : Number(id);
  const [name, setName] = useState('');
  const [match, setMatch] = useState<'all' | 'any'>('all');
  const [rules, setRules] = useState<Rule[]>([defaultRule()]);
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
        setMatch(r.root.match);
        setRules(r.root.rules.filter((x): x is Rule => 'field' in x));
        setSort(r.sort ?? { field: 'random', dir: 'asc' });
        setLimit(r.limit ? String(r.limit) : '');
      });
  }, [pid]);

  const smart: SmartRules = {
    root: { match, rules },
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

  const update = (i: number, patch: Partial<Rule>) =>
    setRules((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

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

        <View style={styles.matchRow}>
          <Txt variant="callout" tone="secondary">
            Match
          </Txt>
          <Chip label="All rules" active={match === 'all'} onPress={() => setMatch('all')} />
          <Chip label="Any rule" active={match === 'any'} onPress={() => setMatch('any')} />
        </View>

        {rules.map((r, i) => (
          <Animated.View key={i} entering={FadeIn} exiting={FadeOut} layout={LinearTransition}>
            <RuleCard
              rule={r}
              onChange={(p) => update(i, p)}
              onRemove={
                rules.length > 1 ? () => setRules((rs) => rs.filter((_, j) => j !== i)) : undefined
              }
            />
          </Animated.View>
        ))}
        <Button
          title="Add rule"
          icon="add"
          kind="secondary"
          onPress={() => setRules((rs) => [...rs, defaultRule('artist')])}
        />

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

function RuleCard({
  rule,
  onChange,
  onRemove,
}: {
  rule: Rule;
  onChange: (p: Partial<Rule>) => void;
  onRemove?: () => void;
}) {
  const { colors } = useTheme();
  const kind = FIELD_KIND[rule.field];
  const [focused, setFocused] = useState(false);
  const pickField = () =>
    showActions({
      title: 'Field',
      actions: FIELDS.map((f) => ({
        label: FIELD_LABEL[f],
        icon: 'pricetag-outline',
        selected: f === rule.field,
        onPress: () => onChange(defaultRule(f)),
      })),
    });
  const pickOp = () =>
    showActions({
      title: FIELD_LABEL[rule.field],
      actions: OPS_BY_KIND[kind].map((op) => ({
        label: OP_LABEL[op],
        icon: 'git-compare-outline',
        selected: op === rule.op,
        onPress: () => onChange({ op }),
      })),
    });

  const input = (
    value: string | number | undefined,
    set: (v: string) => void,
    placeholder: string,
    track = false,
  ) => (
    <TextInput
      value={value === undefined ? '' : String(value)}
      onChangeText={set}
      onFocus={track ? () => setFocused(true) : undefined}
      onBlur={track ? () => setFocused(false) : undefined}
      accessibilityLabel={`${FIELD_LABEL[rule.field]} value`}
      placeholder={placeholder}
      placeholderTextColor={colors.textTertiary}
      keyboardType={kind === 'text' ? 'default' : 'number-pad'}
      style={[typeScale.body, styles.input, { color: colors.text, backgroundColor: colors.fill }]}
    />
  );
  const asValue = (v: string) => (kind === 'text' ? v : v === '' ? undefined : Number(v));

  return (
    <Card style={styles.card}>
      <View style={styles.cardTop}>
        <Pressable
          onPress={pickField}
          style={[styles.pill, { backgroundColor: colors.accentSoft }]}
        >
          <Txt variant="callout" tone="accent" style={{ fontWeight: '700' }}>
            {FIELD_LABEL[rule.field]}
          </Txt>
          <Ionicons name="chevron-down" size={14} color={colors.accent} />
        </Pressable>
        <Pressable onPress={pickOp} style={[styles.pill, { backgroundColor: colors.fill }]}>
          <Txt variant="callout">{OP_LABEL[rule.op]}</Txt>
          <Ionicons name="chevron-down" size={14} color={colors.textSecondary} />
        </Pressable>
        <View style={{ flex: 1 }} />
        {onRemove && <IconButton name="close" size={18} label="Remove rule" onPress={onRemove} />}
      </View>
      {kind === 'mood' && (
        <View style={styles.moods}>
          {MOODS.map((m) => (
            <Chip
              key={m.id}
              label={m.title}
              icon={m.icon}
              active={rule.value === m.id}
              onPress={() => onChange({ value: m.id })}
            />
          ))}
        </View>
      )}
      {kind !== 'bool' && kind !== 'mood' && rule.op !== 'never' && (
        <View style={styles.cardTop}>
          {input(
            rule.value,
            (v) => onChange({ value: asValue(v) }),
            kind === 'date'
              ? 'Days'
              : kind === 'number'
                ? 'Value'
                : hasSuggestions(rule.field)
                  ? `Type or pick ${FIELD_LABEL[rule.field].toLowerCase()}`
                  : 'Text',
            true,
          )}
          {rule.op === 'between' && (
            <>
              <Txt variant="callout" tone="secondary">
                and
              </Txt>
              {input(
                rule.value2,
                (v) => onChange({ value2: v === '' ? undefined : Number(v) }),
                'Value',
              )}
            </>
          )}
          {kind === 'date' && (
            <Txt variant="callout" tone="secondary">
              days
            </Txt>
          )}
        </View>
      )}
      {kind === 'text' &&
        hasSuggestions(rule.field) &&
        (focused || !String(rule.value ?? '').trim()) && (
          <ValueHints
            field={rule.field}
            text={String(rule.value ?? '')}
            selected={String(rule.value ?? '')}
            onPick={(value) => {
              Keyboard.dismiss();
              onChange({ value });
            }}
          />
        )}
      {(kind === 'number' || kind === 'date') && rule.op !== 'never' && (
        <PresetChips rule={rule} onPick={(p) => onChange(p)} />
      )}
    </Card>
  );
}

/** Values from your library for a text rule, filtered by what you typed. */
function ValueHints({
  field,
  text,
  selected,
  onPick,
}: {
  field: SuggestField;
  text: string;
  selected: string;
  onPick: (value: string) => void;
}) {
  const { data } = useQuery((db) => valueSuggestions(db, field, text), [field, text]);
  if (!data?.length) return null;
  const icon: IconName =
    field === 'artist' || field === 'albumArtist'
      ? 'person-outline'
      : field === 'album'
        ? 'disc-outline'
        : field === 'composer'
          ? 'create-outline'
          : field === 'format'
            ? 'document-outline'
            : 'pricetag-outline';
  return (
    <View style={styles.moods} accessibilityLabel="Suggestions">
      {data.map((s) => (
        <Chip
          key={s.value}
          label={`${s.value} · ${s.songs}`}
          icon={field === 'genre' ? genreIcon(s.value) : icon}
          active={s.value === selected}
          onPress={() => onPick(s.value)}
        />
      ))}
    </View>
  );
}

/** One-tap values for numbers and dates (decades of your songs for Year). */
function PresetChips({ rule, onPick }: { rule: Rule; onPick: (p: Partial<Rule>) => void }) {
  const isYear = rule.field === 'year';
  const { data: decades } = useQuery(
    (db) => (isYear ? decadePresets(db) : Promise.resolve([])),
    [isYear],
  );
  const presets: Preset[] = isYear ? (decades ?? []) : (PRESETS[rule.field] ?? []);
  if (!presets.length) return null;
  return (
    <View style={styles.moods}>
      {presets.map((p) => {
        const active =
          rule.value === p.value && (p.op ? rule.op === p.op && rule.value2 === p.value2 : true);
        return (
          <Chip
            key={p.label}
            label={p.label}
            active={active}
            onPress={() =>
              onPick(p.op ? { op: p.op, value: p.value, value2: p.value2 } : { value: p.value })
            }
          />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  body: { padding: layout.gutter, gap: space.lg, paddingBottom: 80 },
  matchRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexWrap: 'wrap' },
  card: { padding: space.md, gap: space.md },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 12,
    height: 34,
    borderRadius: radius.full,
  },
  input: { flex: 1, height: 42, borderRadius: radius.md, paddingHorizontal: space.md },
  moods: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
});
