import { router, useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';

import { albumTracks, getAlbum } from '@/db/repos/library';
import { useQuery } from '@/hooks/useQuery';
import { backdrop, type Palette } from '@/lib/color';
import { useTheme } from '@/theme/ThemeProvider';
import { radius } from '@/theme/tokens';
import { openAlbumActions, openImportSheet } from '@/ui/actions';
import { Artwork, EmptyState, fmtDuration, IconButton, plural } from '@/ui/primitives';
import { CollectionScreen } from '@/ui/Screen';

export default function AlbumScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const albumId = Number(id);
  const { isDark } = useTheme();
  const { data: album, loading } = useQuery((db) => getAlbum(db, albumId), [albumId]);
  const { data: tracks } = useQuery((db) => albumTracks(db, albumId), [albumId]);

  let tint: string | undefined;
  try {
    const p = album?.palette ? (JSON.parse(album.palette) as Palette) : null;
    tint = p ? backdrop(p.base, isDark) + (isDark ? 'CC' : '55') : undefined;
  } catch {
    tint = undefined;
  }

  if (!loading && !album)
    return (
      <EmptyState
        icon="disc-outline"
        title="Album not found"
        action={{ label: 'Back', icon: 'chevron-back', onPress: () => router.back() }}
        style={{ flex: 1 }}
      />
    );

  const meta = album
    ? [album.year, plural(album.trackCount, 'song'), fmtDuration(album.duration)]
        .filter(Boolean)
        .join(' · ')
    : undefined;
  const multiDisc = new Set((tracks ?? []).map((t) => t.discNo ?? 1)).size > 1;

  return (
    <CollectionScreen
      title={album?.title ?? ''}
      subtitle={album?.albumArtist}
      onSubtitlePress={() => album?.albumArtistId && router.push(`/artist/${album.albumArtistId}`)}
      meta={meta}
      tint={tint}
      tracks={tracks ?? []}
      loading={!tracks}
      numbered={!multiDisc}
      cover={
        <Artwork
          uri={album?.artwork}
          size="100%"
          seed={album?.title ?? ''}
          rounded={radius.xl}
          icon="disc"
        />
      }
      right={
        album && (
          <View style={{ flexDirection: 'row' }}>
            <IconButton
              name="add"
              label="Add music to this album"
              onPress={() =>
                openImportSheet({ kind: 'album', albumId: album.id, name: album.title })
              }
            />
            <IconButton
              name="create-outline"
              label="Edit album"
              onPress={() => router.push(`/edit/album/${album.id}`)}
            />
            <IconButton
              name="ellipsis-horizontal"
              label="Album options"
              onPress={() => void openAlbumActions(album)}
            />
          </View>
        )
      }
    />
  );
}
