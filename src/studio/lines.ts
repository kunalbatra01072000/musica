import { openDb } from '../db/client';
import { getLyrics } from '../db/repos/lyrics';
import type { StudioAsset } from '../db/repos/studio';
import { parseLyrics } from '../lyrics/lrc';
import { karaokeLines, type KaraokeLine } from './melody';

/** The karaoke lines of a song: its lyrics (synced, or plain) timed with the sung words. */
export async function linesFor(
  trackId: number,
  a: Pick<StudioAsset, 'words'>,
  duration: number,
): Promise<KaraokeLine[]> {
  const lyr = await getLyrics(await openDb(), trackId);
  const parsed = lyr ? parseLyrics(lyr.content) : null;
  const lyricLines = parsed?.synced
    ? parsed.lines
    : parsed?.text
      ? parsed.text.split('\n').map((text) => ({ time: 0, text }))
      : null;
  return karaokeLines(lyricLines, a.words, duration);
}
