import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { ScrollView, StyleSheet, View } from 'react-native';

import { openDb } from '@/db/client';
import { artistAlbums, artistTracks, getArtist, setArtistArtwork } from '@/db/repos/library';
import { artistSongsByYear, latestEvolution, undatedArtistSongs } from '@/db/repos/remix';
import { WITH_PLAYS, useQuery } from '@/hooks/useQuery';
import type { Palette } from '@/lib/color';
import { gcArtwork } from '@/lib/maintenance';
import { playTracks } from '@/player/engine';
import { useCurrentTrack, usePlayer } from '@/player/store';
import { shufflePlay, startRadio } from '@/radio/start';
import { pickEras } from '@/remix/select';
import { bumpLibrary } from '@/store/library';
import { useTheme } from '@/theme/ThemeProvider';
import { layout, space } from '@/theme/tokens';
import { openAlbumActions, openImportSheet, openTrackActions, togglePin } from '@/ui/actions';
import { DragToAlbum, useAlbumDrag } from '@/ui/albumDrag';
import { pickArtworkImage } from '@/ui/artworkPicker';
import { AlbumTile, TrackItem } from '@/ui/items';
import {
  Artwork,
  Button,
  EmptyState,
  IconButton,
  plural,
  PressableScale,
  SectionHeader,
  Txt,
} from '@/ui/primitives';
import { FloatingBar, PlayShuffle, useBottomPad } from '@/ui/Screen';
import { showActions } from '@/ui/sheets';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useState } from 'react';

export default function ArtistScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const artistId = Number(id);
  const insets = useSafeAreaInsets();
  const pad = useBottomPad();
  const [scrolled, setScrolled] = useState(false);
  const lifted = useAlbumDrag((s) => s.lifted);
  const current = useCurrentTrack();
  const playing = usePlayer((s) => s.playing);
  const { colors } = useTheme();
  const { data: artist, loading } = useQuery((db) => getArtist(db, artistId), [artistId]);
  const { data: tracks } = useQuery((db) => artistTracks(db, artistId), [artistId], {
    on: WITH_PLAYS,
  });
  const { data: albums } = useQuery((db) => artistAlbums(db, artistId), [artistId]);
  const { data: evolution } = useQuery(
    async (db) => {
      const [songs, remix, undated] = await Promise.all([
        artistSongsByYear(db, artistId),
        latestEvolution(db, artistId),
        undatedArtistSongs(db, artistId),
      ]);
      return {
        eras: pickEras(songs).length,
        undated: undated.length,
        remixTrackId: remix?.trackId ?? null,
      };
    },
    [artistId],
  );

  if (!loading && !artist)
    return <EmptyState icon="person-outline" title="Artist not found" style={{ flex: 1 }} />;
  const all = tracks ?? [];
  const name = artist?.name ?? '';
  // Albums, then singles and EPs (songs released on their own) in their own row.
  const fullAlbums = (albums ?? []).filter((a) => a.releaseType === 'album');
  const singles = (albums ?? []).filter((a) => a.releaseType !== 'album');

  const setImage = async (art: { path: string; palette: Palette | null } | null) => {
    const db = await openDb();
    await setArtistArtwork(db, artistId, art?.path ?? null, art?.palette ?? null);
    bumpLibrary();
    void gcArtwork(db);
  };
  const editImage = () =>
    showActions({
      title: name,
      actions: [
        {
          label: artist?.ownArtwork ? 'Choose another photo' : 'Choose photo',
          icon: 'image-outline',
          onPress: () => void pickArtworkImage().then((art) => art && setImage(art)),
        },
        ...(artist?.ownArtwork
          ? [
              {
                label: 'Use album artwork',
                icon: 'disc-outline' as const,
                onPress: () => void setImage(null),
              },
            ]
          : []),
      ],
    });

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        scrollEnabled={!lifted}
        onScroll={(e) => setScrolled(e.nativeEvent.contentOffset.y > 160)}
        scrollEventThrottle={32}
        contentContainerStyle={{ paddingBottom: pad }}
      >
        <View style={[styles.hero, { paddingTop: insets.top + 56 }]}>
          <PressableScale
            onPress={editImage}
            disabled={!artist}
            accessibilityLabel="Change artist image"
          >
            <Artwork uri={artist?.artwork} size={168} seed={name} rounded={84} icon="person" />
            <View style={[styles.camera, { backgroundColor: colors.elevated }]}>
              <Ionicons name="camera" size={16} color={colors.text} />
            </View>
          </PressableScale>
          <Txt variant="display" style={{ textAlign: 'center' }} numberOfLines={2}>
            {name}
          </Txt>
          {artist && (
            <Txt variant="subhead" tone="secondary">
              {[
                fullAlbums.length ? plural(fullAlbums.length, 'album') : null,
                singles.length ? plural(singles.length, 'single') : null,
                plural(artist.trackCount, 'song'),
              ]
                .filter(Boolean)
                .join(' · ')}
            </Txt>
          )}
          <PlayShuffle tracks={all} context={name} />
          {all.length > 0 && (
            <Button
              title="Artist radio"
              icon="radio-outline"
              kind="ghost"
              onPress={() =>
                void startRadio({ title: name, seedTracks: all.slice(0, 12), artistId, lead: 1 })
              }
            />
          )}
          {!!evolution && (evolution.eras >= 2 || (evolution.undated > 0 && all.length >= 3)) && (
            <Button
              title={
                evolution.remixTrackId
                  ? 'Evolution remix'
                  : evolution.eras >= 2
                    ? `Evolution remix · ${evolution.eras} eras`
                    : 'Evolution remix · find years'
              }
              icon="color-wand-outline"
              kind="ghost"
              onPress={() =>
                evolution.remixTrackId
                  ? router.push(`/remix/${evolution.remixTrackId}`)
                  : router.push({ pathname: '/remix/new', params: { artist: String(artistId) } })
              }
            />
          )}
        </View>

        {all.length > 0 && (
          <>
            <SectionHeader title="Top songs" />
            {all.slice(0, 5).map((t, i) => (
              <DragToAlbum key={t.id} ids={() => [t.id]} onLongPress={() => openTrackActions(t)}>
                <TrackItem
                  track={t}
                  active={current?.id === t.id}
                  playing={playing}
                  onPress={() => void playTracks(all, i, { context: name })}
                  onMore={() => openTrackActions(t)}
                />
              </DragToAlbum>
            ))}
          </>
        )}

        {[
          { title: 'Albums', list: fullAlbums },
          { title: 'Singles & EPs', list: singles },
        ].map(
          (row) =>
            !!row.list.length && (
              <View key={row.title}>
                <SectionHeader title={row.title} />
                <ScrollView
                  horizontal
                  scrollEnabled={!lifted}
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ paddingHorizontal: layout.gutter, gap: space.md }}
                >
                  {row.list.map((a) => (
                    <AlbumTile
                      key={a.id}
                      album={a}
                      width={148}
                      draggable
                      onPress={() => router.push(`/album/${a.id}`)}
                      onLongPress={() => void openAlbumActions(a)}
                    />
                  ))}
                </ScrollView>
              </View>
            ),
        )}

        {all.length > 5 && (
          <>
            <SectionHeader title="All songs" />
            {all.slice(5).map((t, i) => (
              <DragToAlbum key={t.id} ids={() => [t.id]} onLongPress={() => openTrackActions(t)}>
                <TrackItem
                  track={t}
                  active={current?.id === t.id}
                  playing={playing}
                  onPress={() => void playTracks(all, i + 5, { context: name })}
                  onMore={() => openTrackActions(t)}
                />
              </DragToAlbum>
            ))}
          </>
        )}
      </ScrollView>
      <FloatingBar
        title={name}
        visible={scrolled}
        right={
          <View style={{ flexDirection: 'row' }}>
            {artist && (
              <IconButton
                name={artist.pinnedAt ? 'pin' : 'pin-outline'}
                label={artist.pinnedAt ? 'Unpin from Library' : 'Pin to top of Library'}
                onPress={() => void togglePin('artist', artist.id, !artist.pinnedAt)}
              />
            )}
            {artist && (
              <IconButton
                name="add"
                label="Add music by this artist"
                onPress={() =>
                  openImportSheet({ kind: 'artist', artistId: artist.id, name: artist.name })
                }
              />
            )}
            <IconButton
              name="shuffle"
              label="Shuffle"
              onPress={() => void shufflePlay(all, name)}
            />
          </View>
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  hero: { alignItems: 'center', gap: space.sm, paddingHorizontal: layout.gutter },
  camera: {
    position: 'absolute',
    right: 8,
    bottom: 8,
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
});
