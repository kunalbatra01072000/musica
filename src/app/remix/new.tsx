import { Ionicons } from '@expo/vector-icons';
import { FlashList } from '@shopify/flash-list';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { Platform, StyleSheet, Switch, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  albumTracks,
  getAlbum,
  getArtist,
  getTracksByIds,
  listTracks,
  type TrackRow,
} from '@/db/repos/library';
import { artistSongsByYear, remixTrackIds, undatedArtistSongs } from '@/db/repos/remix';
import { preparedTrackIds } from '@/db/repos/studio';
import { useQuery } from '@/hooks/useQuery';
import { findReleaseYears } from '@/online/findYears';
import { albumRemixSongs, MAX_SONGS, pickEras } from '@/remix/select';
import { type RemixRequest, useRemixJob } from '@/remix/job';
import { startRemix } from '@/remix/start';
import { RemixProgress } from '@/remix/ui/RemixProgress';
import { LengthSlider } from '@/remix/ui/LengthSlider';
import { LengthPicker } from '@/remix/ui/LengthPicker';
import { useStudio } from '@/studio/model';
import { queuePrepare } from '@/studio/queue';
import { toast } from '@/store/toast';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space, type as typeScale } from '@/theme/tokens';
import { TrackItem } from '@/ui/items';
import {
  Artwork,
  Button,
  EmptyState,
  IconButton,
  plural,
  RowSkeletons,
  Txt,
} from '@/ui/primitives';

/**
 * New remix: pick songs (or, with ?artist=, an artist's evolution), then musica analyses, plans
 * and mixes them. ?ids= preselects songs (from a selection, album or playlist).
 */
export default function NewRemix() {
  const { ids, artist, album } = useLocalSearchParams<{
    ids?: string;
    artist?: string;
    album?: string;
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

  if (running) return <RemixProgress />;
  if (albumId !== null) return <AlbumRemix albumId={albumId} onStart={start} />;
  return artistId !== null ? (
    <Evolution artistId={artistId} onStart={start} />
  ) : (
    <PickForRemix preset={ids} onStart={start} />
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
            durations={(data?.tracks ?? []).filter((t) => data?.songs.has(t.id)).map((t) => t.duration)}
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
    const [all, remixes, prepared] = await Promise.all([
      listTracks(db, 'title'),
      remixTrackIds(db),
      preparedTrackIds(db),
    ]);
    return {
      songs: all.filter((t) => !remixes.has(t.id) && !t.longForm && t.duration >= 45),
      prepared,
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
      if (p.length >= MAX_SONGS) {
        toast(`Up to ${MAX_SONGS} songs in a remix`, 'information-circle');
        return p;
      }
      return [...p, id];
    });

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
        />
      </View>
      {loading ? (
        <RowSkeletons />
      ) : !shown.length ? (
        <EmptyState icon="search" title="No songs" />
      ) : (
        <FlashList
          data={shown}
          extraData={{ order, auto }}
          keyExtractor={(t) => String(t.id)}
          keyboardDismissMode="on-drag"
          contentContainerStyle={{ paddingBottom: 360 }}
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
        {picked.length >= 2 && (
          <Txt variant="caption" tone="secondary">
            {ready
              ? `${ready} of ${picked.length} songs can join mashups (their singing is separated).`
              : 'Songs prepared for karaoke can join mashups; the rest blend as a DJ mix.'}
          </Txt>
        )}
        {studioOn && ready < picked.length && picked.length >= 2 && (
          <Button
            title={`Prepare ${plural(unprepared.length, 'song')} for mashups (takes a while)`}
            kind="ghost"
            icon="layers-outline"
            onPress={() => void prepareRest()}
          />
        )}
        {picked.length >= 2 && (
          <LengthSlider durations={durations} scale={scale} onChange={setScale} />
        )}
        <Button
          title={
            picked.length < 2
              ? 'Pick at least 2 songs'
              : `Make remix · ${plural(picked.length, 'song')}`
          }
          icon="color-wand"
          disabled={picked.length < 2}
          onPress={() => onStart({ kind: 'mix', trackIds: picked, keepOrder: !auto, scale })}
        />
      </View>
    </View>
  );
}

function Evolution({
  artistId,
  onStart,
}: {
  artistId: number;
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
      const eras = pickEras(songs);
      const tracks = await getTracksByIds(
        db,
        eras.map((e) => e.song.id),
      );
      const byId = new Map<number, TrackRow>(tracks.map((t) => [t.id, t]));
      return {
        artist,
        undated: undated.length,
        eras: eras.map((e) => ({ ...e, track: byId.get(e.song.id) })),
      };
    },
    [artistId],
  );
  const name = data?.artist?.name ?? 'Artist';
  const eras = data?.eras ?? [];
  const undated = data?.undated ?? 0;
  const findYears = {
    label: 'Find release years online',
    icon: 'calendar-outline' as const,
    onPress: () => void findReleaseYears(artistId, name),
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
      {loading ? (
        <RowSkeletons />
      ) : eras.length < 2 ? (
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
          keyExtractor={(e) => String(e.song.id)}
          contentContainerStyle={{ paddingBottom: 250, paddingTop: space.sm }}
          ListHeaderComponent={
            <Txt
              variant="subhead"
              tone="secondary"
              style={{ paddingHorizontal: layout.gutter, paddingBottom: space.md }}
            >
              {name}’s story in one mix: a song from each era, oldest first, each blending into the
              next.
              {undated
                ? ` ${plural(undated, 'song')} ${undated === 1 ? 'has' : 'have'} no year and ${undated === 1 ? 'is' : 'are'} left out.`
                : ''}
            </Txt>
          }
          ListFooterComponent={
            undated ? (
              <Button
                title={findYears.label}
                icon={findYears.icon}
                kind="ghost"
                onPress={findYears.onPress}
              />
            ) : null
          }
          renderItem={({ item, index }) => (
            <View style={styles.era}>
              <View style={styles.timeline}>
                {index > 0 && (
                  <View style={[styles.lineUp, { backgroundColor: colors.separator }]} />
                )}
                {index < eras.length - 1 && (
                  <View style={[styles.lineDown, { backgroundColor: colors.separator }]} />
                )}
                <View style={[styles.dot, { backgroundColor: colors.accent }]} />
              </View>
              <Artwork
                uri={item.track?.artwork}
                size={52}
                seed={item.song.album ?? item.song.title}
              />
              <View style={{ flex: 1 }}>
                <Txt variant="caption" tone="accent" style={{ fontWeight: '700' }}>
                  {item.caption}
                </Txt>
                <Txt variant="callout" numberOfLines={1} style={{ fontWeight: '600' }}>
                  {item.song.title}
                </Txt>
              </View>
            </View>
          )}
        />
      )}
      {eras.length >= 2 && (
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
          <LengthPicker
            kind="evolution"
            durations={eras.map((e) => e.track?.duration ?? 200)}
          />
          <Button
            title={`Make evolution remix · ${plural(eras.length, 'era')}`}
            icon="color-wand"
            onPress={() => onStart({ kind: 'evolution', artistId, artistName: name })}
          />
        </View>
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
  lineUp: { position: 'absolute', top: 0, height: '50%', width: 2 },
  lineDown: { position: 'absolute', bottom: 0, height: '50%', width: 2 },
});
