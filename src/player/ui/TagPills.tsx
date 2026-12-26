import { Ionicons } from '@expo/vector-icons';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

import { openDb } from '../../db/client';
import { trackGenres, updateTracks } from '../../db/repos/library';
import { pendingSuggestions } from '../../db/repos/analysis';
import { setSongMood, songMood } from '../../db/repos/mood';
import { useQuery } from '../../hooks/useQuery';
import { type MoodId, moodById, MOODS } from '../../mood/moods';
import { useTheme } from '../../theme/ThemeProvider';
import { radius, space, type as typeScale } from '../../theme/tokens';
import { bumpLibrary } from '../../store/library';
import { genreIcon } from '../../ui/tagIcons';
import { haptic, type IconName, PressableScale, Txt } from '../../ui/primitives';
import { openRatingSheet } from '../../ui/rating';
import { showCustomSheet } from '../../ui/sheets';
import { refreshQueue } from '../engine';

/** Genres shown as pills; the rest are summed up in a "+N" pill. */
const MAX_GENRES = 3;

async function songTags(trackId: number) {
  const db = await openDb();
  const [genres, mood, row] = await Promise.all([
    trackGenres(db, trackId),
    songMood(db, trackId),
    db.get<{ rating: number }>('SELECT rating FROM tracks WHERE id = ?', [trackId]),
  ]);
  return { genres: genres.map((g) => g.name), ...mood, rating: row?.rating ?? 0 };
}

/**
 * Small icon-only pills under the song's title in the full player: its genres and its mood.
 * Tapping one opens a sheet to change them. Regular songs only (the player hides it for remixes,
 * recordings and long-form audio).
 */
export function TagPills({
  trackId,
  title,
  reduced,
}: {
  trackId: number;
  title: string;
  reduced: boolean;
}) {
  const { data } = useQuery(() => songTags(trackId), [trackId]);
  if (!data) return <View style={styles.row} />;
  const open = () => openTagSheet(trackId, title);
  const shown = data.genres.slice(0, MAX_GENRES);
  const more = data.genres.length - shown.length;
  const mood = data.mood ? moodById(data.mood) : undefined;
  return (
    <Animated.View
      key={trackId}
      entering={reduced ? undefined : FadeIn.duration(220)}
      style={styles.row}
    >
      {shown.length ? (
        shown.map((g) => (
          <Pill key={g} icon={genreIcon(g)} label={`Genre: ${g}. Change genres`} onPress={open} />
        ))
      ) : (
        <Pill icon="pricetag-outline" label="No genre. Add a genre" onPress={open} dashed />
      )}
      {more > 0 && (
        <Pill
          text={`+${more}`}
          label={`${more} more ${more === 1 ? 'genre' : 'genres'}: ${data.genres.slice(MAX_GENRES).join(', ')}. Change genres`}
          onPress={open}
        />
      )}
      <View style={styles.divider} />
      {mood ? (
        <Pill
          icon={mood.icon}
          label={`Mood: ${mood.title}${data.picked ? ', picked by you' : ''}. Change mood`}
          onPress={open}
          picked={data.picked}
        />
      ) : (
        <Pill icon="happy-outline" label="No mood yet. Pick a mood" onPress={open} dashed />
      )}
      <View style={styles.divider} />
      {data.rating ? (
        <Pill
          icon="star"
          text={String(data.rating)}
          label={`Rated ${data.rating} of 5 stars. Change rating`}
          onPress={() => openRatingSheet([trackId], data.rating, title)}
        />
      ) : (
        <Pill
          icon="star-outline"
          text="Rate"
          label="Not rated. Rate this song"
          onPress={() => openRatingSheet([trackId], 0, title)}
          dashed
        />
      )}
    </Animated.View>
  );
}

function Pill({
  icon,
  text,
  label,
  onPress,
  dashed,
  picked,
}: {
  icon?: IconName;
  text?: string;
  label: string;
  onPress: () => void;
  dashed?: boolean;
  picked?: boolean;
}) {
  return (
    <PressableScale
      onPress={onPress}
      hapticOnPress
      hitSlop={6}
      scaleTo={0.88}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={[
        styles.pill,
        dashed && styles.dashed,
        picked && { backgroundColor: 'rgba(255,255,255,0.3)' },
      ]}
    >
      {icon && <Ionicons name={icon} size={14} color="#fff" />}
      {!!text && (
        <Txt variant="caption" tone="white" style={{ fontWeight: '700' }}>
          {text}
        </Txt>
      )}
    </PressableScale>
  );
}

/** The sheet behind the pills: add or remove genres, pick a mood or go back to automatic. */
export function openTagSheet(trackId: number, title: string) {
  haptic.impact();
  showCustomSheet(() => <TagSheet trackId={trackId} title={title} />);
}

async function sheetData(trackId: number) {
  const db = await openDb();
  const [tags, all, pending] = await Promise.all([
    songTags(trackId),
    db.all<{ name: string }>('SELECT name FROM genres ORDER BY name COLLATE NOCASE'),
    pendingSuggestions(db, trackId),
  ]);
  return {
    ...tags,
    suggested: pending.flatMap((g) => g.names.map((n) => n.name)),
    library: all.map((g) => g.name),
    // What the mood would be without your pick.
    auto: tags.picked ? (await songMood(db, trackId, { ignorePick: true })).mood : tags.mood,
  };
}

async function saveGenres(trackId: number, names: string[]) {
  await updateTracks(await openDb(), [trackId], { genres: names });
  bumpLibrary();
  // Genres decide long-form playback (audiobook, podcast…), which the queue's songs carry.
  void refreshQueue();
}

async function saveMood(trackId: number, mood: MoodId | null) {
  await setSongMood(await openDb(), [trackId], mood);
  bumpLibrary();
}

const norm = (s: string) => s.trim().toLowerCase();

function TagSheet({ trackId, title }: { trackId: number; title: string }) {
  const { colors } = useTheme();
  const { data } = useQuery(() => sheetData(trackId), [trackId]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  if (!data) return <View style={{ height: 320 }} />;

  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    haptic.tap();
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };
  const has = new Set(data.genres.map(norm));
  const add = (name: string) => {
    const n = name.trim();
    if (!n || has.has(norm(n))) return;
    setText('');
    void run(() => saveGenres(trackId, [...data.genres, n]));
  };
  const remove = (name: string) =>
    void run(() =>
      saveGenres(
        trackId,
        data.genres.filter((g) => norm(g) !== norm(name)),
      ),
    );
  const q = norm(text);
  const ideas = [...new Set([...data.suggested, ...data.library])]
    .filter((g) => !has.has(norm(g)) && (!q || norm(g).includes(q)))
    .slice(0, 12);
  const autoMood = data.auto ? moodById(data.auto) : undefined;

  return (
    <ScrollView
      bounces={false}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{
        paddingHorizontal: space.xl,
        gap: space.md,
        paddingBottom: space.sm,
      }}
    >
      <View>
        <Txt variant="headline">Genre & mood</Txt>
        <Txt variant="subhead" tone="secondary" numberOfLines={1}>
          {title}
        </Txt>
      </View>

      <Txt variant="caption" tone="secondary" style={styles.heading}>
        Genres
      </Txt>
      <View style={styles.wrap}>
        {data.genres.length ? (
          data.genres.map((g) => (
            <SheetChip
              key={g}
              icon={genreIcon(g)}
              label={g}
              a11y={`Remove ${g}`}
              trailing="close"
              active
              onPress={() => remove(g)}
            />
          ))
        ) : (
          <Txt variant="subhead" tone="tertiary">
            No genre yet
          </Txt>
        )}
      </View>
      <TextInput
        value={text}
        onChangeText={setText}
        placeholder="Add a genre"
        placeholderTextColor={colors.textTertiary}
        returnKeyType="done"
        onSubmitEditing={() => add(text)}
        accessibilityLabel="Add a genre"
        style={[typeScale.body, styles.input, { color: colors.text, backgroundColor: colors.fill }]}
      />
      {(ideas.length > 0 || (q && !has.has(q))) && (
        <View style={styles.wrap}>
          {q && !ideas.some((g) => norm(g) === q) && !has.has(q) && (
            <SheetChip
              icon="add"
              label={text.trim()}
              a11y={`Add ${text.trim()}`}
              onPress={() => add(text)}
            />
          )}
          {ideas.map((g) => (
            <SheetChip
              key={g}
              icon={genreIcon(g)}
              label={g}
              a11y={`Add ${g}${data.suggested.includes(g) ? ', suggested' : ''}`}
              onPress={() => add(g)}
              suggested={data.suggested.includes(g)}
            />
          ))}
        </View>
      )}

      <Txt variant="caption" tone="secondary" style={styles.heading}>
        Mood
      </Txt>
      <View style={styles.wrap}>
        <SheetChip
          icon="sparkles-outline"
          label={autoMood ? `Automatic · ${autoMood.title}` : 'Automatic'}
          a11y={`Automatic mood${autoMood ? `, ${autoMood.title}` : ', none yet'}`}
          active={!data.picked}
          onPress={() => data.picked && void run(() => saveMood(trackId, null))}
        />
        {MOODS.map((m) => {
          const on = data.picked && data.mood === m.id;
          return (
            <SheetChip
              key={m.id}
              icon={m.icon}
              label={m.title}
              a11y={`${m.title}${on ? ', selected' : ''}`}
              active={on}
              onPress={() => !on && void run(() => saveMood(trackId, m.id))}
            />
          );
        })}
      </View>
      <Txt variant="subhead" tone="tertiary">
        Your choices win over what musica detects or finds online. Reset to original in Edit info
        makes them automatic again.
      </Txt>
    </ScrollView>
  );
}

function SheetChip({
  icon,
  label,
  a11y,
  onPress,
  active,
  trailing,
  suggested,
}: {
  icon: IconName;
  label: string;
  a11y: string;
  onPress: () => void;
  active?: boolean;
  trailing?: IconName;
  suggested?: boolean;
}) {
  const { colors } = useTheme();
  const fg = active ? colors.bg : colors.text;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      accessibilityState={{ selected: !!active }}
      style={({ pressed }) => [
        styles.chip,
        { backgroundColor: active ? colors.text : colors.fill, opacity: pressed ? 0.7 : 1 },
        suggested && { borderWidth: 1, borderColor: colors.accent },
      ]}
    >
      <Ionicons name={icon} size={14} color={fg} />
      <Txt variant="subhead" style={{ color: fg, fontWeight: '600' }} numberOfLines={1}>
        {label}
      </Txt>
      {trailing && <Ionicons name={trailing} size={14} color={fg} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: 28 },
  pill: {
    minWidth: 30,
    height: 26,
    paddingHorizontal: 8,
    borderRadius: 13,
    flexDirection: 'row',
    gap: 3,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.16)',
  },
  dashed: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: 'rgba(255,255,255,0.45)',
  },
  divider: { width: 1, height: 14, backgroundColor: 'rgba(255,255,255,0.25)' },
  heading: { textTransform: 'uppercase', fontWeight: '600', marginTop: space.xs },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    height: 34,
    borderRadius: radius.full,
  },
  input: { height: 46, borderRadius: radius.lg, paddingHorizontal: space.lg },
});
