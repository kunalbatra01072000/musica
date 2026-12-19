import { router, useLocalSearchParams } from 'expo-router';
import { ScrollView, StyleSheet, View } from 'react-native';

import { artistAlbums, artistTracks, getArtist } from '@/db/repos/library';
import { useQuery } from '@/hooks/useQuery';
import { playTracks } from '@/player/engine';
import { useCurrentTrack, usePlayer } from '@/player/store';
import { startRadio } from '@/radio/start';
import { layout, space } from '@/theme/tokens';
import { openAlbumActions, openTrackActions } from '@/ui/actions';
import { AlbumTile, TrackItem } from '@/ui/items';
import { Artwork, Button, EmptyState, IconButton, plural, SectionHeader, Txt } from '@/ui/primitives';
import { FloatingBar, PlayShuffle, useBottomPad } from '@/ui/Screen';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useState } from 'react';

export default function ArtistScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const artistId = Number(id);
  const insets = useSafeAreaInsets();
  const pad = useBottomPad();
  const [scrolled, setScrolled] = useState(false);
  const current = useCurrentTrack();
  const playing = usePlayer((s) => s.playing);
  const { data: artist, loading } = useQuery((db) => getArtist(db, artistId), [artistId]);
  const { data: tracks } = useQuery((db) => artistTracks(db, artistId), [artistId]);
  const { data: albums } = useQuery((db) => artistAlbums(db, artistId), [artistId]);

  if (!loading && !artist)
    return <EmptyState icon="person-outline" title="Artist not found" style={{ flex: 1 }} />;
  const all = tracks ?? [];
  const name = artist?.name ?? '';

  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        onScroll={(e) => setScrolled(e.nativeEvent.contentOffset.y > 160)}
        scrollEventThrottle={32}
        contentContainerStyle={{ paddingBottom: pad }}
      >
        <View style={[styles.hero, { paddingTop: insets.top + 56 }]}>
          <Artwork uri={artist?.artwork} size={168} seed={name} rounded={84} icon="person" />
          <Txt variant="display" style={{ textAlign: 'center' }} numberOfLines={2}>
            {name}
          </Txt>
          {artist && (
            <Txt variant="subhead" tone="secondary">
              {plural(artist.albumCount, 'album')} · {plural(artist.trackCount, 'song')}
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
        </View>

        {all.length > 0 && (
          <>
            <SectionHeader title="Top songs" />
            {all.slice(0, 5).map((t, i) => (
              <TrackItem
                key={t.id}
                track={t}
                active={current?.id === t.id}
                playing={playing}
                onPress={() => void playTracks(all, i, { context: name })}
                onLongPress={() => openTrackActions(t)}
                onMore={() => openTrackActions(t)}
              />
            ))}
          </>
        )}

        {!!albums?.length && (
          <>
            <SectionHeader title="Albums" />
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ paddingHorizontal: layout.gutter, gap: space.md }}
            >
              {albums.map((a) => (
                <AlbumTile
                  key={a.id}
                  album={a}
                  width={148}
                  onPress={() => router.push(`/album/${a.id}`)}
                  onLongPress={() => void openAlbumActions(a)}
                />
              ))}
            </ScrollView>
          </>
        )}

        {all.length > 5 && (
          <>
            <SectionHeader title="All songs" />
            {all.slice(5).map((t, i) => (
              <TrackItem
                key={t.id}
                track={t}
                active={current?.id === t.id}
                playing={playing}
                onPress={() => void playTracks(all, i + 5, { context: name })}
                onLongPress={() => openTrackActions(t)}
                onMore={() => openTrackActions(t)}
              />
            ))}
          </>
        )}
      </ScrollView>
      <FloatingBar
        title={name}
        visible={scrolled}
        right={
          <IconButton
            name="shuffle"
            label="Shuffle"
            onPress={() => void playTracks(all, 0, { shuffle: true, context: name })}
          />
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  hero: { alignItems: 'center', gap: space.sm, paddingHorizontal: layout.gutter },
});
