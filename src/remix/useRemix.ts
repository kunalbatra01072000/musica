import { useEffect, useState } from 'react';

import { openDb } from '../db/client';
import { getTracksByIds, type TrackRow } from '../db/repos/library';
import { getRemixByTrack, type Remix } from '../db/repos/remix';
import { useQuery } from '../hooks/useQuery';
import { useCurrentTrack, usePlayer } from '../player/store';
import { useLibraryVersion } from '../store/library';
import type { Chapter } from './plan';

/** Remixes are rendered to files named remix-<uuid>.m4a (the name can't be edited). */
export const isRemixTrack = (t: Pick<TrackRow, 'originalName'> | null | undefined) =>
  !!t?.originalName?.startsWith('remix-');

const cache = new Map<number, Remix | null>();

/** The remix behind a library song (null for ordinary songs). */
export function useRemix(
  track: Pick<TrackRow, 'id' | 'originalName'> | null | undefined,
): Remix | null {
  const id = track && isRemixTrack(track) ? track.id : null;
  const version = useLibraryVersion((s) => s.version);
  const [loaded, setLoaded] = useState<{ id: number; remix: Remix | null } | null>(null);
  useEffect(() => {
    if (id === null) return;
    let alive = true;
    void (async () => {
      const r = await getRemixByTrack(await openDb(), id);
      cache.set(id, r);
      if (alive) setLoaded({ id, remix: r });
    })();
    return () => {
      alive = false;
    };
  }, [id, version]);
  if (id === null) return null;
  return loaded?.id === id ? loaded.remix : (cache.get(id) ?? null);
}

/** Index of the chapter playing at `position`. */
export function chapterIndex(chapters: Chapter[], position: number): number {
  let i = 0;
  for (let k = 0; k < chapters.length; k++) if (chapters[k]!.at <= position + 0.25) i = k;
  return i;
}

/** The song of the remix that's playing now (null when the current song isn't a remix). */
export function useMixNow(): { remix: Remix; chapter: Chapter; index: number } | null {
  const track = useCurrentTrack();
  const remix = useRemix(track);
  const chapters = remix?.plan.chapters;
  const index = usePlayer((s) => (chapters?.length ? chapterIndex(chapters, s.position) : -1));
  if (!remix || !chapters?.length || index < 0) return null;
  return { remix, chapter: chapters[index]!, index };
}

/** Cover and colours of a remix's songs, so the player can follow the mix. */
export interface MixSongArt {
  artwork: string | null;
  palette: string | null;
}

/** Each source song's cover and palette, by track id (null until loaded, or for no remix). */
export function useMixArt(remix: Remix | null): Map<number, MixSongArt> | null {
  const key = remix ? remix.sources.join(',') : '';
  const { data } = useQuery(
    async (db) => {
      if (!key) return null;
      const tracks = await getTracksByIds(db, key.split(',').map(Number));
      return new Map<number, MixSongArt>(
        tracks.map((t) => [t.id, { artwork: t.artwork, palette: t.palette }]),
      );
    },
    [key],
  );
  return data ?? null;
}
