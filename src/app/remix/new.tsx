import { Ionicons } from '@expo/vector-icons';
import { FlashList } from '@shopify/flash-list';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import {
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  albumTracks,
  getAlbum,
  getArtist,
  getTrack,
  getTracksByIds,
  listTracks,
  type TrackRow,
} from '@/db/repos/library';
import {
  artistSongsByYear,
  MEGAMIX_SONGS,
  remixDecades,
  remixTrackIds,
  rulesMood,
  smartRemixSongs,
  undatedArtistSongs,
} from '@/db/repos/remix';
import { getPlaylist, parseRules } from '@/db/repos/playlists';
import { type RuleGroup, type SmartRules, validateRules } from '@/playlists/rules';
import { defaultRule, RulesEditor } from '@/playlists/ui/RulesEditor';
import { preparedTrackIds } from '@/db/repos/studio';
import { useQuery } from '@/hooks/useQuery';
import { findReleaseYears } from '@/online/findYears';
import {
  albumRemixSongs,
  type Era,
  eraAlternatives,
  insertEra,
  keptEras,
  MAX_ERAS,
  MAX_MEDLEY_SONGS,
  MAX_SONGS,
  missingEras,
  pickEras,
  sortEras,
  swapCaption,
} from '@/remix/select';
import { remixable, whyNoneRemixable } from '@/remix/eligible';
import { type RemixRequest, useRemixJob } from '@/remix/job';
import { type EditKind, LOOP_MINUTES, RADIO_SECONDS } from '@/remix/edit';
import { estimateLength, lengthLabel } from '@/remix/length';
import { DEFAULT_CADENCE, type Recipe } from '@/remix/plan';
import { startRemix } from '@/remix/start';
import { JourneyPicker, type JourneyChoice } from '@/remix/ui/JourneyPicker';
import { OptionRow } from '@/remix/ui/OptionRow';
import { type SoundChoice, SoundPicker, soundOf } from '@/remix/ui/SoundPicker';
import { SOUNDS } from '@/remix/sound';
import { JOURNEYS } from '@/remix/labels';
import { VersusMaker } from '@/remix/ui/VersusMaker';
import { RemixProgress } from '@/remix/ui/RemixProgress';
import { LengthSlider } from '@/remix/ui/LengthSlider';
import { LengthPicker } from '@/remix/ui/LengthPicker';
import { useStudio } from '@/studio/model';
import { queuePrepare } from '@/studio/queue';
import { toast } from '@/store/toast';
import { SheetHost, showActions } from '@/ui/sheets';
import { ToastHost } from '@/ui/ToastHost';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space, type as typeScale } from '@/theme/tokens';
import { TrackItem } from '@/ui/items';
import {
  Artwork,
  Button,
  Chip,
  EmptyState,
  haptic,
  IconButton,
  type IconName,
  plural,
  RowSkeletons,
  Txt,
} from '@/ui/primitives';

/**
 * New remix: pick songs (or, with ?artist=, an artist's evolution), then musica analyses, plans
 * and mixes them. ?ids= preselects songs (from a selection, album or playlist).
 */
export default function NewRemix() {
  const { ids, artist, album, since, smart, playlist, edit, versus } = useLocalSearchParams<{
    ids?: string;
    artist?: string;
    album?: string;
    /** Smart remix: songs chosen by rules (?playlist= starts from a smart playlist's rules). */
    smart?: string;
    playlist?: string;
    /** "Change songs": when the evolution was made (epoch ms), to bring in eras added since. */
    since?: string;
    /** Remix this song: an extended mix, radio edit or loop of one song. */
    edit?: string;
    /** A vs B: this song's vocals over another's beat (or the other way round). */
    versus?: string;
  }>();
  const artistId = artist ? Number(artist) : null;
  const albumId = album ? Number(album) : null;
  const running = useRemixJob((s) => s.running);
  // The remix is made in the background; the maker closes straight away. The work starts once
  // the sheet has gone: on iOS, state changes and heavy analysis during the dismissal can leave the
  // native transition unfinished, and then the whole app stops taking touches.
  const start = (req: RemixRequest) => {
    if (router.canGoBack()) router.back();
    setTimeout(() => void startRemix(req), Platform.OS === 'ios' ? 800 : 300);
  };

  let body;
  if (running) body = <RemixProgress />;
  else if (edit) body = <EditSong trackId={Number(edit)} onStart={start} />;
  else if (versus) body = <VersusMaker trackId={Number(versus)} onStart={start} />;
  else if (smart || playlist)
    body = <SmartRemix playlistId={playlist ? Number(playlist) : null} onStart={start} />;
  else if (albumId !== null) body = <AlbumRemix albumId={albumId} onStart={start} />;
  else if (artistId !== null)
    body = (
      <Evolution
        artistId={artistId}
        preset={ids}
        since={since ? Number(since) : undefined}
        onStart={start}
      />
    );
  else body = <PickForRemix preset={ids} onStart={start} />;
  // The maker is a native page sheet on iOS: sheets and toasts must be hosted inside it, or they
  // can't be shown over it (and a sheet left half-presented behind it blocks every touch).
  return (
    <View style={{ flex: 1 }}>
      {body}
      <SheetHost />
      <ToastHost />
    </View>
  );
}

const EDITS: { value: EditKind; title: string; text: string; icon: IconName }[] = [
  {
    value: 'extended',
    title: 'Extended mix',
    text: 'A DJ intro, a breakdown into one more chorus and a long outro.',
    icon: 'expand-outline',
  },
  {
    value: 'radio',
    title: 'Radio edit',
    text: 'About 3½ minutes: straight to the point, a verse or two fewer, a tidy fade.',
    icon: 'radio-outline',
  },
  {
    value: 'loop',
    title: 'Loop',
    text: 'Keeps going by jumping between parts that sound alike, so it never just restarts.',
    icon: 'infinite-outline',
  },
];

/** Remix this song: an extended mix, radio edit or loop of one song, re-arranged on its bars. */
function EditSong({ trackId, onStart }: { trackId: number; onStart: (r: RemixRequest) => void }) {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { data } = useQuery(
    async (db) => {
      const [track, prepared] = await Promise.all([getTrack(db, trackId), preparedTrackIds(db)]);
      return { track, stems: prepared.has(trackId) };
    },
    [trackId],
  );
  const [edit, setEdit] = useState<EditKind>('extended');
  const [minutes, setMinutes] = useState<number>(LOOP_MINUTES[0]);
  const [sound, setSound] = useState<SoundChoice>('original');
  const track = data?.track;
  const speed = SOUNDS[sound as keyof typeof SOUNDS]?.speed ?? 1;
  const about = !track
    ? ''
    : edit === 'extended'
      ? `About ${Math.round((track.duration * 1.5) / speed / 60)} min`
      : edit === 'radio'
        ? `About ${Math.max(1, Math.round(Math.min(track.duration, RADIO_SECONDS) / speed / 60))} min`
        : `About ${Math.round(minutes / speed)} min`;
  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen
        options={{
          title: 'Remix this song',
          headerLeft: () => (
            <IconButton name="close" label="Cancel" onPress={() => router.back()} />
          ),
        }}
      />
      <ScrollView
        contentContainerStyle={{ padding: layout.gutter, gap: space.md, paddingBottom: 220 }}
      >
        <View style={styles.editHead}>
          <Artwork uri={track?.artwork} size={88} seed={track?.album ?? track?.title ?? 'song'} />
          <View style={{ flex: 1, gap: 2 }}>
            <Txt variant="headline" numberOfLines={2}>
              {track?.title ?? ''}
            </Txt>
            <Txt variant="subhead" tone="secondary" numberOfLines={1}>
              {track?.artist ?? ''}
            </Txt>
            <Txt variant="caption" tone="tertiary">
              {SOUNDS[sound as keyof typeof SOUNDS]?.changesPitch
                ? 'Re-arranged on its own bars, then played at the sound you chose.'
                : 'Re-arranged on its own bars: nothing is sped up or changed in key.'}
            </Txt>
          </View>
        </View>
        {EDITS.map((e) => {
          const on = e.value === edit;
          return (
            <Pressable
              key={e.value}
              onPress={() => {
                haptic.tap();
                setEdit(e.value);
              }}
              style={[
                styles.editCard,
                {
                  backgroundColor: on ? colors.accentSoft : colors.fill,
                  borderColor: on ? colors.accent : 'transparent',
                },
              ]}
              accessibilityRole="radio"
              accessibilityState={{ selected: on }}
              accessibilityLabel={`${e.title}. ${e.text}`}
            >
              <Ionicons name={e.icon} size={24} color={on ? colors.accent : colors.text} />
              <View style={{ flex: 1, gap: 2 }}>
                <Txt
                  variant="callout"
                  tone={on ? 'accent' : 'primary'}
                  style={{ fontWeight: '700' }}
                >
                  {e.title}
                </Txt>
                <Txt variant="caption" tone="secondary">
                  {e.text}
                  {e.value === 'extended' && data?.stems
                    ? ' Its separated vocals make the breakdown an acapella.'
                    : ''}
                </Txt>
              </View>
            </Pressable>
          );
        })}
        {edit === 'loop' && (
          <View style={styles.loopRow}>
            {LOOP_MINUTES.map((m) => (
              <Chip
                key={m}
                label={`${m} min`}
                active={m === minutes}
                onPress={() => setMinutes(m)}
              />
            ))}
          </View>
        )}
      </ScrollView>
      <View
        style={[
          styles.panel,
          {
            backgroundColor: colors.elevated,
            borderColor: colors.separator,
            paddingBottom: insets.bottom + space.md,
          },
        ]}
      >
        <Txt variant="caption" tone="secondary">
          {about}
          {edit === 'loop' ? ' · a long one takes a while to make' : ''}
        </Txt>
        <SoundPicker value={sound} onChange={setSound} />
        <Button
          title={`Make ${EDITS.find((e) => e.value === edit)!.title.toLowerCase()}`}
          icon="color-wand"
          disabled={!track}
          onPress={() =>
            onStart({
              kind: 'mix',
              trackIds: [trackId],
              keepOrder: true,
              recipe: {
                mode: 'edit',
                edit,
                ...(edit === 'loop' ? { minutes } : {}),
                ...(soundOf(sound) ? { sound: soundOf(sound) } : {}),
              },
            })
          }
        />
      </View>
    </View>
  );
}

function AlbumRemix({ albumId, onStart }: { albumId: number; onStart: (r: RemixRequest) => void }) {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const [keepOrder, setKeepOrder] = useState(true);
  const { data, loading } = useQuery(
    async (db) => {
      const [album, tracks, remixes] = await Promise.all([
        getAlbum(db, albumId),
        albumTracks(db, albumId),
        remixTrackIds(db),
      ]);
      const songs = albumRemixSongs(tracks, remixes);
      return { album, tracks, songs: new Set(songs.map((t) => t.id)) };
    },
    [albumId],
  );
  const count = data?.songs.size ?? 0;
  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen
        options={{
          title: 'Album remix',
          headerLeft: () => (
            <IconButton name="close" label="Cancel" onPress={() => router.back()} />
          ),
        }}
      />
      {loading ? (
        <RowSkeletons />
      ) : count < 2 ? (
        <EmptyState
          icon="disc-outline"
          title="An album remix needs at least two full-length songs"
          style={{ flex: 1 }}
        />
      ) : (
        <FlashList
          data={data?.tracks ?? []}
          keyExtractor={(t) => String(t.id)}
          contentContainerStyle={{ paddingBottom: 290 }}
          ListHeaderComponent={
            <View style={styles.albumHead}>
              <Artwork uri={data?.album?.artwork} size={120} seed={data?.album?.title ?? 'album'} />
              <View style={{ flex: 1, gap: 2 }}>
                <Txt variant="headline" numberOfLines={2}>
                  {data?.album?.title}
                </Txt>
                {!!data?.album?.albumArtist && (
                  <Txt variant="subhead" tone="secondary" numberOfLines={1}>
                    {data.album.albumArtist}
                  </Txt>
                )}
                <Txt variant="caption" tone="tertiary">
                  The whole album as one continuous mix: the best part of every song, each one
                  flowing into the next.
                </Txt>
              </View>
            </View>
          }
          renderItem={({ item }) => {
            const inMix = data?.songs.has(item.id);
            return (
              <View style={[styles.albumRow, !inMix && { opacity: 0.4 }]}>
                <Txt variant="subhead" tone="tertiary" style={{ width: 24, textAlign: 'right' }}>
                  {item.trackNo ?? ''}
                </Txt>
                <Txt variant="callout" numberOfLines={1} style={{ flex: 1 }}>
                  {item.title}
                </Txt>
                <Ionicons
                  name={inMix ? 'checkmark-circle' : 'remove-circle-outline'}
                  size={20}
                  color={inMix ? colors.accent : colors.textTertiary}
                  accessibilityLabel={inMix ? 'In the remix' : 'Too short to mix'}
                />
              </View>
            );
          }}
        />
      )}
      {count >= 2 && (
        <View
          style={[
            styles.panel,
            {
              backgroundColor: colors.elevated,
              borderColor: colors.separator,
              paddingBottom: insets.bottom + space.md,
            },
          ]}
        >
          <View style={styles.switchRow}>
            <View style={{ flex: 1 }}>
              <Txt variant="callout" style={{ fontWeight: '600' }}>
                Keep the album’s order
              </Txt>
              <Txt variant="caption" tone="secondary">
                {keepOrder
                  ? 'Plays through the album as it was sequenced'
                  : 'musica reorders songs so they flow'}
              </Txt>
            </View>
            <Switch
              value={keepOrder}
              onValueChange={setKeepOrder}
              accessibilityLabel="Keep the album’s order"
            />
          </View>
          <LengthPicker
            kind="album"
            durations={(data?.tracks ?? [])
              .filter((t) => data?.songs.has(t.id))
              .map((t) => t.duration)}
          />
          <Button
            title={`Make album remix · ${plural(count, 'song')}`}
            icon="color-wand"
            onPress={() =>
              onStart({
                kind: 'album',
                albumId,
                artistId: data?.album?.albumArtistId ?? undefined,
                keepOrder,
              })
            }
          />
        </View>
      )}
    </View>
  );
}

function PickForRemix({
  preset,
  onStart,
}: {
  preset?: string;
  onStart: (r: RemixRequest) => void;
}) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const studioOn = useStudio((s) => s.enabled);
  const { data, loading } = useQuery(async (db) => {
    const [all, remixes, prepared, decades] = await Promise.all([
      listTracks(db, 'title'),
      remixTrackIds(db),
      preparedTrackIds(db),
      remixDecades(db),
    ]);
    return {
      songs: all.filter((t) => remixable(t, remixes)),
      why: whyNoneRemixable(all, remixes),
      prepared,
      decades,
    };
  });
  const [q, setQ] = useState('');
  const [chosen, setPicked] = useState<number[]>(() =>
    (preset ?? '')
      .split(',')
      .map(Number)
      .filter((n) => Number.isFinite(n) && n > 0)
      .slice(0, MAX_SONGS),
  );
  const [auto, setAuto] = useState(true);
  const [scale, setScale] = useState(1);
  const [mode, setMode] = useState<'mix' | 'medley'>('mix');
  const [journey, setJourney] = useState<JourneyChoice>('classic');
  const [cadence, setCadence] = useState(DEFAULT_CADENCE);
  const [tricks, setTricks] = useState<Tricks>('some');
  const [sound, setSound] = useState<SoundChoice>('original');
  const cap = mode === 'medley' ? MAX_MEDLEY_SONGS : MAX_SONGS;
  const recipe = recipeOf(mode, journey, cadence, tricks, sound);
  const songs = useMemo(() => data?.songs ?? [], [data]);
  // A preset (selection, album) may include songs that can't be remixed.
  const picked = useMemo(() => {
    if (!data) return chosen;
    const ok = new Set(data.songs.map((s) => s.id));
    return chosen.filter((id) => ok.has(id));
  }, [chosen, data]);
  const order = useMemo(() => new Map(picked.map((id, i) => [id, i + 1])), [picked]);
  const durations = useMemo(() => {
    const byId = new Map((data?.songs ?? []).map((s) => [s.id, s.duration]));
    return picked.map((id) => byId.get(id) ?? 180);
  }, [picked, data]);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return songs;
    return songs.filter((t) =>
      `${t.title} ${t.artist ?? ''} ${t.album ?? ''}`.toLowerCase().includes(s),
    );
  }, [songs, q]);

  const toggle = (id: number) =>
    setPicked((p) => {
      if (p.includes(id)) return p.filter((x) => x !== id);
      if (p.length >= cap) {
        toast(
          `Up to ${cap} songs in a ${mode === 'medley' ? 'medley' : 'remix'}`,
          'information-circle',
        );
        return p;
      }
      return [...p, id];
    });
  const changeMode = (m: 'mix' | 'medley') => {
    setMode(m);
    if (m === 'mix' && picked.length > MAX_SONGS) {
      setPicked(picked.slice(0, MAX_SONGS));
      toast(
        `A remix takes up to ${MAX_SONGS} songs: kept the first ${MAX_SONGS}`,
        'information-circle',
      );
    }
  };
  const megamix = (decade: number, songs: number) =>
    showActions({
      title: `The ${decade}s: Megamix`,
      subtitle: `Your ${Math.min(songs, MEGAMIX_SONGS)} most played songs from the ${decade}s, oldest first, hook to hook`,
      actions: [
        {
          label: 'Make the megamix',
          icon: 'color-wand',
          onPress: () => onStart({ kind: 'mix', recipe: { mode: 'medley', decade } }),
        },
      ],
    });
  const medleyLength = useMemo(
    () =>
      mode === 'medley' && durations.length >= 2
        ? lengthLabel(estimateLength(durations, 1, 'mix', { mode: 'medley' }))
        : null,
    [mode, durations],
  );

  const ready = picked.filter((id) => data?.prepared.has(id)).length;
  const unprepared = picked.filter((id) => !data?.prepared.has(id));
  const prepareRest = async () => {
    let n = 0;
    for (const t of songs.filter((s) => unprepared.includes(s.id)))
      if (await queuePrepare(t, true)) n++;
    toast(
      n ? `Preparing ${plural(n, 'song')} for mashups in the background` : 'Already on the way',
      'layers',
    );
  };

  const [step, setStep] = useState<'pick' | 'options'>('pick');
  const keyboard = useKeyboardOpen();
  const pickedLength =
    picked.length < 2
      ? null
      : mode === 'medley'
        ? medleyLength
        : lengthLabel(estimateLength(durations, scale));
  const styleLabel = [
    mode === 'medley' ? 'Medley' : 'DJ mix',
    journey !== 'classic' ? JOURNEYS[journey].name : null,
    sound !== 'original' ? SOUNDS[sound].label : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const make = () => onStart({ kind: 'mix', trackIds: picked, keepOrder: !auto, scale, recipe });
  const makeTitle = `Make ${mode === 'medley' ? 'medley' : 'remix'}`;

  if (step === 'options')
    return (
      <View style={{ flex: 1 }}>
        <Stack.Screen
          options={{
            title: 'Remix options',
            headerLeft: () => (
              <IconButton
                name="chevron-back"
                label="Back to songs"
                onPress={() => setStep('pick')}
              />
            ),
          }}
        />
        <ScrollView
          contentContainerStyle={{
            padding: layout.gutter,
            gap: space.md,
            paddingBottom: insets.bottom + 140,
          }}
        >
          <Pressable
            onPress={() => setStep('pick')}
            style={({ pressed }) => [
              styles.summary,
              { backgroundColor: colors.fill },
              pressed && { opacity: 0.7 },
            ]}
            accessibilityRole="button"
            accessibilityLabel={`${plural(picked.length, 'song')} picked. Change songs`}
          >
            <Ionicons name="musical-notes" size={18} color={colors.accent} />
            <Txt variant="callout" style={{ flex: 1, fontWeight: '600' }}>
              {plural(picked.length, 'song')}
            </Txt>
            <Txt variant="callout" tone="accent">
              Change
            </Txt>
          </Pressable>
          <View style={styles.switchRow}>
            <View style={{ flex: 1 }}>
              <Txt variant="callout" style={{ fontWeight: '600' }}>
                Let musica choose the order
              </Txt>
              <Txt variant="caption" tone="secondary">
                {auto
                  ? 'So tempo, key and energy flow from song to song'
                  : 'In the order you tapped them'}
              </Txt>
            </View>
            <Switch
              value={auto}
              onValueChange={setAuto}
              accessibilityLabel="Let musica choose the order"
            />
          </View>
          {mode === 'mix' && (
            <LengthSlider durations={durations} scale={scale} onChange={setScale} />
          )}
          <OptionRow
            label="Style"
            value={mode}
            onChange={changeMode}
            options={[
              {
                value: 'mix',
                label: 'DJ mix',
                hint: 'the best part of each song',
                icon: 'disc-outline',
              },
              {
                value: 'medley',
                label: 'Medley',
                hint: `just the hooks, up to ${MAX_MEDLEY_SONGS} songs`,
                icon: 'flash-outline',
              },
            ]}
            note={
              mode === 'medley'
                ? `Hook to hook with quick cuts${medleyLength ? ` · ${medleyLength.replace('About', 'about')}` : ''}`
                : undefined
            }
          />
          <JourneyPicker
            journey={journey}
            cadence={cadence}
            onJourney={setJourney}
            onCadence={setCadence}
          />
          {journey !== 'sleep' && <TricksRow value={tricks} onChange={setTricks} />}
          <SoundPicker value={sound} onChange={setSound} />
          <Txt variant="caption" tone="secondary">
            {ready
              ? `${ready} of ${picked.length} songs can join mashups (their singing is separated).`
              : 'Songs prepared for karaoke can join mashups; the rest blend as a DJ mix.'}
          </Txt>
          {studioOn && ready < picked.length && (
            <Button
              title={`Prepare ${plural(unprepared.length, 'song')} for mashups (takes a while)`}
              kind="ghost"
              icon="layers-outline"
              onPress={() => void prepareRest()}
            />
          )}
        </ScrollView>
        <View
          style={[
            styles.bar,
            {
              backgroundColor: colors.elevated,
              borderColor: colors.separator,
              paddingBottom: insets.bottom + space.sm,
            },
          ]}
        >
          <Button
            title={`${makeTitle} · ${plural(picked.length, 'song')}${pickedLength ? ` · ${pickedLength.replace('About ', '~')}` : ''}`}
            icon="color-wand"
            onPress={make}
          />
        </View>
      </View>
    );

  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen
        options={{
          title: picked.length ? `${picked.length} in the remix` : 'New remix',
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
          placeholder="Find songs"
          placeholderTextColor={colors.textTertiary}
          style={[typeScale.body, { flex: 1, color: colors.text, paddingVertical: 0 }]}
          autoCorrect={false}
          returnKeyType="search"
          accessibilityLabel="Find songs"
        />
        {!!q && (
          <IconButton name="close-circle" label="Clear search" size={18} onPress={() => setQ('')} />
        )}
      </View>
      {loading ? (
        <RowSkeletons />
      ) : !shown.length ? (
        q.trim() || songs.length ? (
          <EmptyState icon="search" title={`No songs match “${q.trim()}”`} />
        ) : (
          <EmptyState icon="color-wand-outline" title="No songs to remix yet" message={data?.why} />
        )
      ) : (
        <FlashList
          data={shown}
          extraData={{ order, auto }}
          keyExtractor={(t) => String(t.id)}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingBottom: insets.bottom + 120 }}
          // Shortcuts scroll away with the list; while searching only results show.
          ListHeaderComponent={
            q.trim() ? null : (
              <View style={{ gap: space.sm, paddingBottom: space.sm }}>
                <Pressable
                  onPress={() => router.setParams({ smart: '1' })}
                  style={({ pressed }) => [
                    styles.smartEntry,
                    { backgroundColor: colors.accentSoft },
                    pressed && { opacity: 0.7 },
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="Smart remix: songs chosen by rules"
                >
                  <Ionicons name="sparkles" size={20} color={colors.accent} />
                  <View style={{ flex: 1 }}>
                    <Txt variant="callout" tone="accent" style={{ fontWeight: '700' }}>
                      Smart remix
                    </Txt>
                    <Txt variant="caption" tone="secondary">
                      Let rules pick the songs (genre, artist, mood…). Remix again picks again.
                    </Txt>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color={colors.accent} />
                </Pressable>
                {!!data?.decades.length && (
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    style={{ flexGrow: 0 }}
                    contentContainerStyle={styles.decades}
                  >
                    <Txt variant="subhead" tone="secondary" style={{ fontWeight: '600' }}>
                      Decade megamix
                    </Txt>
                    {data.decades.map((d) => (
                      <Chip
                        key={d.decade}
                        label={`${d.decade}s`}
                        icon="flash-outline"
                        onPress={() => megamix(d.decade, d.songs)}
                      />
                    ))}
                  </ScrollView>
                )}
              </View>
            )
          }
          renderItem={({ item }) => (
            <TrackItem
              track={item}
              selecting
              selected={order.has(item.id)}
              onPress={() => toggle(item.id)}
              right={
                !auto && order.has(item.id) ? (
                  <View style={[styles.badge, { backgroundColor: colors.accent }]}>
                    <Txt variant="caption" tone="onAccent" style={{ fontWeight: '700' }}>
                      {order.get(item.id)}
                    </Txt>
                  </View>
                ) : undefined
              }
            />
          )}
        />
      )}
      {/* One compact bar: the songs stay in view (hidden while typing, so results show). */}
      {!keyboard && (
        <View
          style={[
            styles.bar,
            styles.barRow,
            {
              backgroundColor: colors.elevated,
              borderColor: colors.separator,
              paddingBottom: insets.bottom + space.sm,
            },
          ]}
        >
          <Pressable
            style={({ pressed }) => [{ flex: 1 }, pressed && { opacity: 0.6 }]}
            disabled={picked.length < 2}
            onPress={() => setStep('options')}
            accessibilityRole="button"
            accessibilityLabel={`Options: ${styleLabel}${pickedLength ? `, ${pickedLength}` : ''}`}
          >
            <Txt variant="callout" style={{ fontWeight: '700' }} numberOfLines={1}>
              {picked.length < 2
                ? picked.length
                  ? '1 song · pick one more'
                  : 'Pick at least 2 songs'
                : `${plural(picked.length, 'song')}${pickedLength ? ` · ${pickedLength.replace('About ', '~')}` : ''}`}
            </Txt>
            {picked.length >= 2 && (
              <Txt variant="caption" tone="accent" numberOfLines={1}>
                {styleLabel} · Options ›
              </Txt>
            )}
          </Pressable>
          <Button
            title={picked.length < 2 ? 'Make' : makeTitle}
            icon="color-wand"
            disabled={picked.length < 2}
            onPress={make}
          />
        </View>
      )}
    </View>
  );
}

/** True while the on-screen keyboard is up (the maker's bar steps aside for search results). */
function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      () => setOpen(true),
    );
    const hide = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      () => setOpen(false),
    );
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return open;
}

/** The recipe for the maker's choices (none for a classic DJ mix without tricks). */
function recipeOf(
  mode: 'mix' | 'medley',
  journey: JourneyChoice,
  cadence: number,
  tricks: Tricks = 'off',
  sound: SoundChoice = 'original',
): Recipe | undefined {
  const r: Recipe = {
    ...(mode === 'medley' ? { mode: 'medley' as const } : {}),
    ...(journey !== 'classic' ? { journey } : {}),
    ...(journey === 'workout' ? { cadence } : {}),
    ...(tricks !== 'off' && journey !== 'sleep' ? { tricks } : {}),
    ...(soundOf(sound) ? { sound: soundOf(sound) } : {}),
  };
  return Object.keys(r).length ? r : undefined;
}

type Tricks = 'off' | 'some' | 'lots';

function TricksRow({ value, onChange }: { value: Tricks; onChange: (t: Tricks) => void }) {
  return (
    <OptionRow
      label="DJ tricks"
      value={value}
      onChange={onChange}
      options={[
        { value: 'off', label: 'Off', hint: 'blends and cuts only', icon: 'remove-circle-outline' },
        {
          value: 'some',
          label: 'Some',
          hint: 'a drop swap or stutter roll now and then',
          icon: 'flash-outline',
        },
        { value: 'lots', label: 'Lots', hint: 'rolls, loops and drop swaps', icon: 'flash' },
      ]}
    />
  );
}

/** Smart remix: rules (as in smart playlists) choose the songs, at most MAX_SONGS. */
function SmartRemix({
  playlistId,
  onStart,
}: {
  playlistId: number | null;
  onStart: (r: RemixRequest) => void;
}) {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { data: pl } = useQuery(
    async (db) => (playlistId ? getPlaylist(db, playlistId) : null),
    [playlistId],
  );
  const saved = pl ? parseRules(pl.rules) : null;
  const [edited, setEdited] = useState<RuleGroup | null>(null);
  const root = edited ?? saved?.root ?? { match: 'all', rules: [defaultRule()] };
  const rules: SmartRules = {
    root,
    sort: saved?.sort?.field === 'mood' ? saved.sort : undefined,
    limit: saved?.limit,
  };
  const error = validateRules(rules);
  const key = JSON.stringify(rules);
  const { data } = useQuery(
    async (db) => (error ? null : smartRemixSongs(db, JSON.parse(key) as SmartRules)),
    [key, error],
  );
  const [scale, setScale] = useState(1);
  const [journey, setJourney] = useState<JourneyChoice>('classic');
  const [cadence, setCadence] = useState(DEFAULT_CADENCE);
  const [tricks, setTricks] = useState<Tricks>('some');
  const [sound, setSound] = useState<SoundChoice>('original');
  const songs = data?.tracks ?? [];
  // A remix named after the playlist only while it uses the playlist's rules as they are.
  const name = saved && !edited ? pl?.name : undefined;
  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen
        options={{
          title: name ? `Smart remix: ${name}` : 'Smart remix',
          headerLeft: () => (
            <IconButton name="close" label="Cancel" onPress={() => router.back()} />
          ),
        }}
      />
      <ScrollView
        contentContainerStyle={{ padding: layout.gutter, gap: space.lg, paddingBottom: 500 }}
        keyboardShouldPersistTaps="handled"
      >
        <Txt variant="subhead" tone="secondary">
          The songs that match these rules, mixed into one. Remix again picks them again, so songs
          you add later that match can join.
        </Txt>
        <RulesEditor group={root} onChange={setEdited} />
        {songs.length > 0 && (
          <View style={{ gap: space.xs }}>
            <Txt variant="headline">In the remix</Txt>
            {songs.map((t) => (
              <View key={t.id} style={styles.smartRow}>
                <Artwork uri={t.artwork} size={40} seed={t.album ?? t.title} />
                <View style={{ flex: 1 }}>
                  <Txt variant="callout" numberOfLines={1}>
                    {t.title}
                  </Txt>
                  <Txt variant="caption" tone="secondary" numberOfLines={1}>
                    {t.artist}
                  </Txt>
                </View>
              </View>
            ))}
          </View>
        )}
      </ScrollView>
      <View
        style={[
          styles.panel,
          {
            backgroundColor: colors.elevated,
            borderColor: colors.separator,
            paddingBottom: insets.bottom + space.md,
          },
        ]}
      >
        <Txt variant="caption" tone={songs.length < 2 && !error ? 'danger' : 'secondary'}>
          {error
            ? 'Finish the rules'
            : !data
              ? ' '
              : songs.length < 2
                ? songs.length
                  ? 'Only one song matches. Loosen the rules for at least two.'
                  : 'No songs match these rules (remixes, audiobooks and songs under 45 s are left out).'
                : data.matched > songs.length
                  ? `${data.matched} songs match; the ${songs.length} ${rulesMoodLabel(rules)} are used.`
                  : `${plural(songs.length, 'song')} match.`}
        </Txt>
        {songs.length >= 2 && (
          <LengthSlider
            durations={songs.map((t) => t.duration)}
            scale={scale}
            onChange={setScale}
          />
        )}
        <JourneyPicker
          journey={journey}
          cadence={cadence}
          onJourney={setJourney}
          onCadence={setCadence}
        />
        {journey !== 'sleep' && <TricksRow value={tricks} onChange={setTricks} />}
        <SoundPicker value={sound} onChange={setSound} />
        <Button
          title={
            songs.length < 2
              ? 'Needs at least 2 songs'
              : `Make smart remix · ${plural(songs.length, 'song')}`
          }
          icon="sparkles"
          disabled={!!error || songs.length < 2}
          onPress={() =>
            onStart({
              kind: 'mix',
              rules,
              rulesName: name,
              scale,
              recipe: recipeOf('mix', journey, cadence, tricks, sound),
            })
          }
        />
      </View>
    </View>
  );
}

const rulesMoodLabel = (r: SmartRules) =>
  r.sort?.field === 'mood' || rulesMood(r.root) ? 'best mood fits' : 'most played';

function Evolution({
  artistId,
  preset,
  since,
  onStart,
}: {
  artistId: number;
  /** "Change songs" on an evolution: its songs, in order. */
  preset?: string;
  since?: number;
  onStart: (r: RemixRequest) => void;
}) {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { data, loading } = useQuery(
    async (db) => {
      const [artist, songs, undated] = await Promise.all([
        getArtist(db, artistId),
        artistSongsByYear(db, artistId),
        undatedArtistSongs(db, artistId),
      ]);
      // Every dated song: eras show their pick, swaps show the others (with covers).
      const tracks = await getTracksByIds(
        db,
        songs.map((x) => x.id),
      );
      return {
        artist,
        undated: undated.length,
        songs,
        eras: pickEras(songs),
        tracks: new Map<number, TrackRow>(tracks.map((t) => [t.id, t])),
      };
    },
    [artistId],
  );
  // The songs going into the remix: musica's picks until you swap or remove one.
  const [picks, setPicks] = useState<Era[] | null>(null);
  // Changing an evolution's songs starts from the ones it has, plus eras added to the library since.
  const initial = useMemo((): { eras: Era[]; fresh: Set<number> } => {
    const none = new Set<number>();
    if (!data) return { eras: [], fresh: none };
    const ids = (preset ?? '')
      .split(',')
      .map(Number)
      .filter((n) => n > 0);
    if (!ids.length) return { eras: data.eras, fresh: none };
    // Re-grouped by the songs' current years, which may have been edited since it was made.
    const kept = keptEras(data.songs, ids);
    if (kept.length < 2) return { eras: data.eras, fresh: none };
    let eras = kept;
    const fresh = new Set<number>();
    for (const e of missingEras(data.songs, ids, since))
      if (e.isNew && eras.length < MAX_ERAS) {
        eras = insertEra(eras, e);
        fresh.add(e.song.id);
      }
    return { eras, fresh };
  }, [data, preset, since]);
  const name = data?.artist?.name ?? 'Artist';
  const eras = picks ?? initial.eras;
  // Eras not in the remix: left out, removed, or new; each can be added back.
  const left = useMemo(
    () =>
      missingEras(
        data?.songs ?? [],
        eras.map((e) => e.song.id),
        since,
      ),
    [data, eras, since],
  );
  const add = (era: Era) => {
    if (eras.length >= MAX_ERAS) {
      toast(`Up to ${MAX_ERAS} eras: remove one first`, 'information-circle');
      return;
    }
    haptic.tap();
    setPicks(insertEra(eras, era));
  };
  const undated = data?.undated ?? 0;
  const findYears = {
    label: 'Find release years online',
    icon: 'calendar-outline' as const,
    onPress: () => void findReleaseYears(artistId, name),
  };

  const remove = (i: number) => {
    const before = eras;
    haptic.tap();
    setPicks(eras.filter((_, k) => k !== i));
    toast(`Removed “${eras[i]!.song.title}”`, 'remove-circle', {
      label: 'Undo',
      onPress: () => setPicks(before),
    });
  };
  const swap = (i: number) => {
    const era = eras[i]!;
    const taken = new Set(eras.map((e) => e.song.id));
    const others = eraAlternatives(data?.songs ?? [], era.song, taken);
    showActions({
      title: era.song.title,
      subtitle: others.length
        ? `Swap for another song from ${era.song.album ? 'this album or ' : ''}${era.song.year}`
        : `No other songs from ${era.song.album ? 'this album or ' : ''}${era.song.year}`,
      actions: [
        ...others.map((o) => ({
          label: `${o.title}${o.album && o.albumId !== era.song.albumId ? ` · ${o.album}` : ''}`,
          icon: 'swap-horizontal-outline' as const,
          onPress: () =>
            setPicks(
              sortEras(
                eras.map((e, k) => (k === i ? { song: o, caption: swapCaption(o, era) } : e)),
              ),
            ),
        })),
        {
          label: 'Remove from the evolution',
          icon: 'remove-circle-outline' as const,
          destructive: true,
          onPress: () => remove(i),
        },
      ],
    });
  };

  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen
        options={{
          title: `${name}: Evolution`,
          headerLeft: () => (
            <IconButton name="close" label="Cancel" onPress={() => router.back()} />
          ),
        }}
      />
      {loading && !data ? (
        <RowSkeletons />
      ) : (data?.eras.length ?? 0) < 2 ? (
        <EmptyState
          icon="time-outline"
          title={
            undated
              ? `Needs songs from two or more years. ${undated} of ${name}’s songs ${undated === 1 ? 'has' : 'have'} no year yet.`
              : 'Needs songs from at least two different years (song or album year)'
          }
          action={undated ? findYears : undefined}
          style={{ flex: 1 }}
        />
      ) : (
        <FlashList
          data={eras}
          extraData={[data, initial.fresh]}
          keyExtractor={(e) => String(e.song.id)}
          contentContainerStyle={{ paddingBottom: 250, paddingTop: space.sm }}
          ListHeaderComponent={
            <Txt
              variant="subhead"
              tone="secondary"
              style={{ paddingHorizontal: layout.gutter, paddingBottom: space.md }}
            >
              {name}’s story in one mix: a song from each era, oldest first, each blending into the
              next. Tap a song to swap it for another from the same album or year
              {left.length ? '; add left-out eras below.' : '.'}
              {initial.fresh.size
                ? ` Added ${plural(initial.fresh.size, 'new era')} since this evolution was made.`
                : ''}
              {undated
                ? ` ${plural(undated, 'song')} ${undated === 1 ? 'has' : 'have'} no year and ${undated === 1 ? 'is' : 'are'} left out.`
                : ''}
            </Txt>
          }
          ListFooterComponent={
            <>
              {left.length > 0 && (
                <View style={{ paddingTop: space.lg }}>
                  <Txt variant="headline" style={{ paddingHorizontal: layout.gutter }}>
                    Not in this evolution
                  </Txt>
                  <Txt
                    variant="caption"
                    tone="tertiary"
                    style={{ paddingHorizontal: layout.gutter, paddingBottom: space.sm }}
                  >
                    Eras left out, removed, or added to your library since. Tap one to add it.
                  </Txt>
                  {left.map((e) => (
                    <Pressable
                      key={e.song.id}
                      onPress={() => add(e)}
                      style={({ pressed }) => [
                        styles.era,
                        pressed && { backgroundColor: colors.fill },
                      ]}
                      accessibilityRole="button"
                      accessibilityLabel={`Add ${e.caption}, ${e.song.title}`}
                    >
                      <View style={styles.timeline}>
                        <View style={[styles.dotOpen, { borderColor: colors.textTertiary }]} />
                      </View>
                      <Artwork
                        uri={data?.tracks.get(e.song.id)?.artwork}
                        size={52}
                        seed={e.song.album ?? e.song.title}
                      />
                      <View style={{ flex: 1 }}>
                        <Txt variant="caption" tone="secondary" style={{ fontWeight: '700' }}>
                          {e.caption}
                          {e.isNew ? '  · NEW' : ''}
                        </Txt>
                        <Txt variant="callout" numberOfLines={1}>
                          {e.song.title}
                        </Txt>
                      </View>
                      <Ionicons name="add-circle" size={24} color={colors.accent} />
                    </Pressable>
                  ))}
                </View>
              )}
              {!!undated && (
                <Button
                  title={findYears.label}
                  icon={findYears.icon}
                  kind="ghost"
                  onPress={findYears.onPress}
                />
              )}
            </>
          }
          renderItem={({ item, index }) => {
            const track = data?.tracks.get(item.song.id);
            return (
              <Pressable
                onPress={() => swap(index)}
                style={({ pressed }) => [styles.era, pressed && { backgroundColor: colors.fill }]}
                accessibilityRole="button"
                accessibilityHint="Swap for another song from the same album or year, or remove it"
              >
                <View style={styles.timeline}>
                  {index > 0 && (
                    <View style={[styles.lineUp, { backgroundColor: colors.separator }]} />
                  )}
                  {index < eras.length - 1 && (
                    <View style={[styles.lineDown, { backgroundColor: colors.separator }]} />
                  )}
                  <View style={[styles.dot, { backgroundColor: colors.accent }]} />
                </View>
                <Artwork uri={track?.artwork} size={52} seed={item.song.album ?? item.song.title} />
                <View style={{ flex: 1 }}>
                  <Txt variant="caption" tone="accent" style={{ fontWeight: '700' }}>
                    {item.caption}
                    {initial.fresh.has(item.song.id) ? '  · NEW' : ''}
                  </Txt>
                  <Txt variant="callout" numberOfLines={1} style={{ fontWeight: '600' }}>
                    {item.song.title}
                  </Txt>
                </View>
                <Ionicons name="swap-horizontal" size={18} color={colors.textTertiary} />
                <IconButton
                  name="close-circle"
                  label={`Remove ${item.song.title}`}
                  size={20}
                  color={colors.textTertiary}
                  onPress={() => remove(index)}
                />
              </Pressable>
            );
          }}
        />
      )}
      {(data?.eras.length ?? 0) >= 2 && (
        <View
          style={[
            styles.panel,
            {
              backgroundColor: colors.elevated,
              borderColor: colors.separator,
              paddingBottom: insets.bottom + space.md,
            },
          ]}
        >
          <LengthPicker kind="evolution" durations={eras.map((e) => e.song.duration)} />
          <Button
            title={
              eras.length < 2
                ? 'Keep at least 2 songs'
                : `Make evolution remix · ${plural(eras.length, 'era')}`
            }
            icon="color-wand"
            disabled={eras.length < 2}
            onPress={() =>
              onStart({
                kind: 'evolution',
                artistId,
                artistName: name,
                trackIds: eras.map((e) => e.song.id),
                captions: Object.fromEntries(eras.map((e) => [e.song.id, e.caption])),
              })
            }
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  smartEntry: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    marginHorizontal: layout.gutter,
    marginTop: space.md,
    padding: space.md,
    borderRadius: radius.lg,
  },
  smartRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, height: 52 },
  summary: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm,
    padding: space.md,
    borderRadius: radius.lg,
  },
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: layout.gutter,
    paddingTop: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  barRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  editHead: { flexDirection: 'row', gap: space.lg, alignItems: 'center' },
  editCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: space.md,
    borderRadius: radius.lg,
    borderWidth: 1.5,
  },
  loopRow: { flexDirection: 'row', gap: space.sm, justifyContent: 'center' },
  decades: {
    alignItems: 'center',
    gap: space.sm,
    paddingHorizontal: layout.gutter,
    paddingTop: space.md,
  },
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
  panel: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    padding: layout.gutter,
    gap: space.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
  },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  albumHead: { flexDirection: 'row', gap: space.lg, padding: layout.gutter, alignItems: 'center' },
  albumRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: layout.gutter,
    height: 48,
  },
  badge: {
    minWidth: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  era: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: layout.gutter,
    height: 72,
  },
  timeline: { width: 14, alignSelf: 'stretch', alignItems: 'center', justifyContent: 'center' },
  dot: { width: 10, height: 10, borderRadius: 5 },
  dotOpen: { width: 10, height: 10, borderRadius: 5, borderWidth: 1.5 },
  lineUp: { position: 'absolute', top: 0, height: '50%', width: 2 },
  lineDown: { position: 'absolute', bottom: 0, height: '50%', width: 2 },
});
