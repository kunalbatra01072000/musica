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

/** A lyric line in a lyric video (src/studio/video.ts): words as [start, end, text]. */
export interface VideoLine {
  start: number;
  end: number;
  words: [number, number, string][];
}

/**
 * The song's lines on the video's clock: the recording's mix starts `offset` seconds into the
 * song and lasts `duration`. Lines outside it are left out; words keep their own timing.
 */
export function videoLines(lines: KaraokeLine[], offset: number, duration: number): VideoLine[] {
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  return lines
    .filter((l) => l.end > offset && l.start < offset + duration && l.words.length)
    .map((l) => ({
      start: r3(l.start - offset),
      end: r3(l.end - offset),
      words: l.words.map((w): [number, number, string] => [
        r3(w.start - offset),
        r3(w.end - offset),
        w.text,
      ]),
    }));
}
