import { router } from 'expo-router';

import { customRemixTracks } from '@/db/repos/remix';
import { useQuery, WITH_PLAYS } from '@/hooks/useQuery';
import { remixAvailable } from '@/remix/job';
import { Artwork, fmtDuration, IconButton, Mosaic } from '@/ui/primitives';
import { CollectionScreen } from '@/ui/Screen';

/**
 * Playlists → Remixes: your own remixes, newest first (built in, can't be deleted). Evolutions
 * and album remixes aren't here: they play from Home, their artist or album, or by voice.
 */
export default function Remixes() {
  const { data: tracks } = useQuery((db) => customRemixTracks(db), [], { on: WITH_PLAYS });
  const total = (tracks ?? []).reduce((n, t) => n + t.duration, 0);
  const covers = [
    ...new Set((tracks ?? []).map((t) => t.artwork).filter((a): a is string => !!a)),
  ].slice(0, 4);
  const create = () => router.push('/remix/new');
  return (
    <CollectionScreen
      title="Remixes"
      subtitle="Your remixes, newest first"
      meta={
        tracks
          ? `${tracks.length} ${tracks.length === 1 ? 'remix' : 'remixes'} · ${fmtDuration(total)}`
          : undefined
      }
      tint="#7F5AF066"
      tracks={tracks ?? []}
      loading={!tracks}
      cover={
        covers.length ? (
          <Artwork uri={covers[0]} size="100%" seed="Remixes" rounded={20} />
        ) : (
          <Mosaic
            covers={[]}
            size="100%"
            seed="Remixes"
            colors={['#7F5AF0', '#2CB67D']}
            icon="color-wand"
            rounded={20}
          />
        )
      }
      empty={{
        icon: 'color-wand-outline',
        title: 'No remixes yet',
        ...(remixAvailable()
          ? { action: { label: 'New remix', icon: 'add', onPress: create } }
          : {}),
      }}
      right={
        remixAvailable() ? <IconButton name="add" label="New remix" onPress={create} /> : undefined
      }
    />
  );
}
