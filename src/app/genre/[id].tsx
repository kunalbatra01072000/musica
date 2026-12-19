import { useLocalSearchParams } from 'expo-router';

import { genreTracks, getGenre } from '@/db/repos/library';
import { useQuery } from '@/hooks/useQuery';
import { genreCollection } from '@/playlists/collections';
import { fallbackGradient, EmptyState, fmtDuration, Mosaic, plural } from '@/ui/primitives';
import { CollectionScreen } from '@/ui/Screen';

export default function GenreScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const genreId = Number(id);
  const { data: genre, loading } = useQuery((db) => getGenre(db, genreId), [genreId]);
  const { data: tracks } = useQuery((db) => genreTracks(db, genreId), [genreId]);

  if (!loading && !genre)
    return <EmptyState icon="pricetags-outline" title="Genre not found" style={{ flex: 1 }} />;
  const name = genre?.name ?? '';
  const covers = [
    ...new Set((tracks ?? []).map((t) => t.artwork).filter((a): a is string => !!a)),
  ].slice(0, 4);
  const total = (tracks ?? []).reduce((n, t) => n + t.duration, 0);

  return (
    <CollectionScreen
      title={name}
      meta={tracks ? `${plural(tracks.length, 'song')} · ${fmtDuration(total)}` : undefined}
      tint={`${fallbackGradient(name)[0]}55`}
      tracks={tracks ?? []}
      loading={!tracks}
      cover={
        <Mosaic
          covers={covers}
          size="100%"
          seed={name}
          colors={covers.length >= 4 ? undefined : genreCollection(name).colors}
          icon="pricetag"
          rounded={20}
        />
      }
    />
  );
}
