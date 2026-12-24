import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import type { AlbumRow, TrackRow } from '@/db/repos/library';
import type { Db } from '@/db/types';
import { keepBest, removeMissing } from '@/health/actions';
import { deviceFiles } from '@/health/device';
import {
  albumsWithoutArtwork,
  type CheckKey,
  type DuplicateGroup,
  findDuplicates,
  missingFiles,
  tracksWithoutGenre,
  tracksWithoutLyrics,
  untaggedTracks,
} from '@/health/health';
import { WITH_LYRICS, useQuery } from '@/hooks/useQuery';
import { setAutoLyrics } from '@/lyrics/auto';
import { withSpeechModel } from '@/lyrics/generateFlow';
import { applyArtwork, ensureOnline, runBulk } from '@/online/apply';
import { type ArtCandidate, confident, findArtwork } from '@/online/artwork';
import { openArtworkSearch } from '@/online/ArtworkSearch';
import { loadOnline, useOnline } from '@/online/settings';
import { playTracks } from '@/player/engine';
import { toast } from '@/store/toast';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, radius, space } from '@/theme/tokens';
import { openTrackActions } from '@/ui/actions';
import { TrackItem } from '@/ui/items';
import { Artwork, Button, Card, EmptyState, plural, RowSkeletons, Txt } from '@/ui/primitives';
import { PageHeader, useBottomPad } from '@/ui/Screen';
import { showActions } from '@/ui/sheets';

const TITLES: Record<Exclude<CheckKey, 'orphans'>, string> = {
  duplicates: 'Duplicates',
  artwork: 'Missing artwork',
  tags: 'Missing info',
  files: 'Missing files',
  lyrics: 'No lyrics',
  genres: 'No genre',
};

export default function HealthCheck() {
  const { check } = useLocalSearchParams<{ check: CheckKey }>();
  const key = (check in TITLES ? check : 'duplicates') as keyof typeof TITLES;
  const pad = useBottomPad();
  return (
    <ScrollView contentContainerStyle={{ paddingBottom: pad }} showsVerticalScrollIndicator={false}>
      <PageHeader title={TITLES[key]} />
      {key === 'duplicates' && <Duplicates />}
      {key === 'artwork' && <MissingArtwork />}
      {(key === 'tags' || key === 'files' || key === 'lyrics' || key === 'genres') && <TrackCheck check={key} />}
    </ScrollView>
  );
}

function Duplicates() {
  const { colors } = useTheme();
  const { data: groups } = useQuery((db) => findDuplicates(db));
  if (!groups) return <RowSkeletons count={6} />;
  if (!groups.length) return <EmptyState icon="checkmark-circle" title="No duplicates" />;
  return (
    <View style={styles.body}>
      <Button
        title={`Keep best of all ${groups.length}`}
        icon="sparkles"
        onPress={() => keepBest(groups)}
      />
      <Txt variant="subhead" tone="secondary" style={{ textAlign: 'center' }}>
        The best copy is lossless or the highest bitrate. Plays, loves and playlists move to it.
      </Txt>
      {groups.map((g) => (
        <Card key={g.key} style={{ paddingVertical: space.sm }}>
          {g.tracks.map((t, i) => (
            <View key={t.id} style={styles.copy}>
              <Artwork uri={t.artwork} size={40} seed={t.album ?? t.title} />
              <View style={{ flex: 1 }}>
                <Txt variant="callout" numberOfLines={1} style={{ fontWeight: '600' }}>
                  {t.title}
                </Txt>
                <Txt variant="subhead" tone="secondary" numberOfLines={1}>
                  {[t.format.toUpperCase(), t.bitrate ? `${t.bitrate} kbps` : null, t.album, plural(t.playCount, 'play')]
                    .filter(Boolean)
                    .join(' · ')}
                </Txt>
              </View>
              {i === 0 ? (
                <View style={[styles.keep, { backgroundColor: colors.accentSoft }]}>
                  <Txt variant="caption" tone="accent">
                    KEEP
                  </Txt>
                </View>
              ) : (
                <Ionicons name="close-circle" size={20} color={colors.textTertiary} />
              )}
            </View>
          ))}
          <Button title="Keep best" kind="ghost" onPress={() => keepBest([g] as DuplicateGroup[])} />
        </Card>
      ))}
    </View>
  );
}

function MissingArtwork() {
  const { colors } = useTheme();
  const online = useOnline((s) => s.enabled);
  const { data: albums } = useQuery((db) => albumsWithoutArtwork(db));
  const [found, setFound] = useState<Map<number, ArtCandidate>>(new Map());
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [searched, setSearched] = useState(false);

  if (!albums) return <RowSkeletons count={6} />;
  if (!albums.length) return <EmptyState icon="checkmark-circle" title="Every album has a cover" />;

  const searchAll = async () => {
    if (!(await ensureOnline())) return;
    const map = new Map<number, ArtCandidate>();
    const sel = new Set<number>();
    const res = await runBulk(
      'Finding covers',
      albums,
      async (a) => {
        const best = (await findArtwork({ title: a.title, artist: a.albumArtist }))[0];
        if (!best || best.score < 0.55) return false;
        map.set(a.id, best);
        if (confident(best)) sel.add(a.id);
        setFound(new Map(map));
        return true;
      },
      { icon: 'image' },
    );
    setFound(map);
    setPicked(sel);
    setSearched(true);
    if (!res.cancelled) toast(map.size ? `Found ${map.size} of ${albums.length} covers` : 'No covers found', 'image');
  };

  const applyPicked = async () => {
    const list = albums.filter((a) => picked.has(a.id) && found.has(a.id));
    const res = await runBulk('Saving covers', list, async (a) => {
      await applyArtwork(a.id, found.get(a.id)!);
      return true;
    });
    if (res.ok) toast(`Updated ${plural(res.ok, 'cover')}`, 'checkmark-circle');
    setFound(new Map());
    setPicked(new Set());
    setSearched(false);
  };

  const toggle = (id: number) =>
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <View style={styles.body}>
      {searched && found.size ? (
        <Button title={`Apply ${plural(picked.size, 'cover')}`} icon="checkmark" disabled={!picked.size} onPress={() => void applyPicked()} />
      ) : (
        <Button
          title={online ? 'Find covers online' : 'Find covers online…'}
          icon="cloud-download-outline"
          onPress={() => void searchAll()}
        />
      )}
      <Card>
        {albums.map((a: AlbumRow) => {
          const c = found.get(a.id);
          return (
            <Pressable
              key={a.id}
              onPress={() =>
                c
                  ? toggle(a.id)
                  : showActions({
                      title: a.title,
                      subtitle: a.albumArtist ?? undefined,
                      actions: [
                        {
                          label: 'Find online',
                          icon: 'cloud-download-outline',
                          onPress: () => void openArtworkSearch(a),
                        },
                        {
                          label: 'Choose image',
                          icon: 'image-outline',
                          onPress: () => router.push(`/edit/album/${a.id}`),
                        },
                        { label: 'Open album', icon: 'disc-outline', onPress: () => router.push(`/album/${a.id}`) },
                      ],
                    })
              }
              style={({ pressed }) => [styles.albumRow, pressed && { backgroundColor: colors.fill }]}
            >
              {c ? (
                <Image source={{ uri: c.thumb }} style={styles.thumb} contentFit="cover" transition={150} />
              ) : (
                <Artwork uri={null} size={48} seed={a.title} icon="disc" />
              )}
              <View style={{ flex: 1 }}>
                <Txt variant="callout" numberOfLines={1} style={{ fontWeight: '600' }}>
                  {a.title}
                </Txt>
                <Txt variant="subhead" tone="secondary" numberOfLines={1}>
                  {c ? `${c.source} · ${c.title}` : (a.albumArtist ?? 'Unknown Artist')}
                </Txt>
              </View>
              {c ? (
                <Ionicons
                  name={picked.has(a.id) ? 'checkmark-circle' : 'ellipse-outline'}
                  size={24}
                  color={picked.has(a.id) ? colors.accent : colors.textTertiary}
                />
              ) : (
                <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
              )}
            </Pressable>
          );
        })}
      </Card>
    </View>
  );
}

type TrackCheckKey = 'tags' | 'files' | 'lyrics' | 'genres';

const LOADERS: Record<TrackCheckKey, (db: Db) => Promise<TrackRow[]>> = {
  tags: (db) => untaggedTracks(db),
  files: (db) => missingFiles(db, deviceFiles),
  lyrics: (db) => tracksWithoutLyrics(db),
  genres: (db) => tracksWithoutGenre(db),
};

function TrackCheck({ check }: { check: TrackCheckKey }) {
  const { data: tracks } = useQuery(LOADERS[check], [check], { on: WITH_LYRICS });
  if (!tracks) return <RowSkeletons count={8} />;
  if (!tracks.length) return <EmptyState icon="checkmark-circle" title="All good" />;

  const action =
    check === 'files' ? (
      <Button title={`Remove ${plural(tracks.length, 'song')}`} kind="danger" icon="trash-outline" onPress={() => removeMissing(tracks)} />
    ) : check === 'lyrics' ? (
      <Button
        title="Get lyrics for all"
        icon="sparkles-outline"
        onPress={() => {
          const go = async () => {
            await setAutoLyrics(true);
            toast('Finding lyrics in the background · see Settings', 'musical-notes');
          };
          // Online lookups need no download; otherwise the speech model writes them.
          void loadOnline().then((online) => (online ? go() : withSpeechModel(go)));
        }}
      />
    ) : (
      <Button
        title={`Edit ${plural(tracks.length, 'song')}`}
        icon="create-outline"
        onPress={() =>
          router.push({ pathname: '/edit/track', params: { ids: tracks.map((t) => t.id).join(',') } })
        }
      />
    );

  return (
    <>
      <View style={[styles.body, { paddingBottom: space.md }]}>{action}</View>
      {tracks.map((t, i) => (
        <TrackItem
          key={t.id}
          track={t}
          onPress={() =>
            check === 'files'
              ? openTrackActions(t)
              : check === 'tags' || check === 'genres'
                ? router.push({ pathname: '/edit/track', params: { ids: String(t.id) } })
                : void playTracks(tracks, i, { shuffle: false })
          }
          onMore={() => openTrackActions(t)}
        />
      ))}
    </>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: layout.gutter, gap: space.md },
  copy: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, height: 58 },
  keep: { paddingHorizontal: 8, height: 22, borderRadius: 11, justifyContent: 'center' },
  albumRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, height: 66 },
  thumb: { width: 48, height: 48, borderRadius: radius.md },
});
