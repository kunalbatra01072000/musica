import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

import { openDb } from '../db/client';
import { getTrack } from '../db/repos/library';
import { getStudioAsset, type Recording } from '../db/repos/studio';
import { heavyJobBusy } from '../lib/heavyJobs';
import { absUri } from '../lib/paths';
import { MusicaStudio } from '../native/studio';
import { linesFor, type VideoLine, videoLines } from './lines';
import { usePrepare } from './prepare';

/**
 * Lyric videos: a recording as a 9:16 MP4 with its artwork, title and the lyrics wiping word by
 * word (modules/musica-studio LyricVideo.kt / .swift), shared through the share sheet.
 */

/** This build can make lyric videos. */
export const videoAvailable = () => !!MusicaStudio?.renderVideo;

export interface VideoSpec {
  width: number;
  height: number;
  fps: number;
  duration: number;
  audio: string;
  artwork: string | null;
  title: string;
  subtitle: string;
  accent: string;
  lines: VideoLine[];
}

/** The video's spec for a recording (lyrics from the song, if it's still in the library). */
export async function videoSpec(r: Recording): Promise<VideoSpec> {
  if (!r.mixPath) throw new Error('Nothing to share yet');
  const audio = new File(absUri(r.mixPath)!);
  if (!audio.exists) throw new Error('This recording’s audio is missing. Try Re-mix');
  let lines: VideoLine[] = [];
  if (r.trackId !== null) {
    const db = await openDb();
    const [t, asset] = await Promise.all([getTrack(db, r.trackId), getStudioAsset(db, r.trackId)]);
    if (t) lines = videoLines(await linesFor(r.trackId, { words: asset?.words ?? null }, t.duration), r.mixStart, r.duration);
  }
  return {
    width: 720,
    height: 1280,
    fps: 24,
    duration: r.duration,
    audio: audio.uri,
    artwork: r.artwork ? (absUri(r.artwork) ?? null) : null,
    title: r.title,
    subtitle: r.artist ? `Sung by you · ${r.artist}` : 'Sung by you',
    accent: '#FFD54A',
    lines,
  };
}

const safeName = (title: string) =>
  title
    .replace(/[\\/:*?"<>|'’‘“”()[\]{}#%&+,;=@!$^`~.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60) || 'Recording';

let busy = false;

/**
 * Makes the lyric video (progress 0..1 as it goes) and opens the share sheet with it ("Save
 * Video" puts it in Photos). One at a time, and not while something heavy runs.
 */
export async function shareLyricVideo(r: Recording, onProgress?: (p: number) => void): Promise<void> {
  const studio = MusicaStudio;
  if (!studio?.renderVideo) throw new Error('Install the latest musica build to share a video');
  if (busy) return;
  if (heavyJobBusy())
    throw new Error('musica is busy preparing a song or making a remix. Try again when it’s done');
  busy = true;
  usePrepare.setState({ exporting: true });
  const sub = studio.addListener('onVideoProgress', (e) => onProgress?.(e.progress));
  try {
    const spec = await videoSpec(r);
    // Staged at the top of the cache like shared recordings, replacing the last one.
    for (const old of new Directory(Paths.cache).list())
      if (old instanceof File && old.name.endsWith(' - musica.mp4')) old.delete();
    const out = new File(Paths.cache, `${safeName(r.title)} - musica.mp4`);
    await studio.renderVideo(JSON.stringify(spec), out.uri);
    await Sharing.shareAsync(out.uri, {
      mimeType: 'video/mp4',
      UTI: 'public.mpeg-4',
      dialogTitle: r.title,
    });
  } finally {
    sub.remove();
    busy = false;
    usePrepare.setState({ exporting: false });
  }
}

export function cancelLyricVideo(): void {
  MusicaStudio?.cancelVideo?.();
}
