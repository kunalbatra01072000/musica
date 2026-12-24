import { getLyrics, type LyricsRow, removeLyrics, setLyrics } from '../db/repos/lyrics';
import { getRemixByTrack, remixesWithSongs } from '../db/repos/remix';
import type { Db } from '../db/types';
import { type LyricLine, parseLyrics } from '../lyrics/lrc';
import { type Lane, playTime, type RemixPlan } from './plan';

/** A line counts as heard when its part plays at least this loud. */
const AUDIBLE = 0.5;
/** Longest a line stays up when the song's next line is far away (s). */
const LINE_MAX = 8;

function laneAt(lane: Lane, t: number): number {
  if (!lane.length) return 1;
  if (t <= lane[0]![0]) return lane[0]![1];
  for (let i = 1; i < lane.length; i++) {
    const [x1, y1] = lane[i]!;
    if (t <= x1) {
      const [x0, y0] = lane[i - 1]!;
      return x1 > x0 ? y0 + ((y1 - y0) * (t - x0)) / (x1 - x0) : y1;
    }
  }
  return lane[lane.length - 1]![1];
}

interface Placed {
  time: number;
  end: number;
  text: string;
  song: number;
  vol: number;
}

const stamp = (s: number) => {
  const cs = Math.round(Math.max(0, s) * 100);
  const m = Math.floor(cs / 6000);
  const rest = cs - m * 6000;
  return `[${String(m).padStart(2, '0')}:${String(Math.floor(rest / 100)).padStart(2, '0')}.${String(rest % 100).padStart(2, '0')}]`;
};

/**
 * Synced lyrics for a remix: each song's timed lines moved to where they play in the mix (through
 * the clip's tempo ride), kept only while that song's vocals are audible. Where two songs overlap,
 * the louder one's lines win. Returns LRC, or null when too little of the mix has words.
 */
export function remixLyrics(
  plan: RemixPlan,
  linesByTrack: Map<number, LyricLine[]>,
  title?: string,
): string | null {
  const trackOf = new Map(plan.chapters.map((c) => [c.song, c.trackId]));
  const placed: Placed[] = [];
  for (const clip of plan.clips) {
    if (clip.part === 'instrumental') continue;
    const lines = linesByTrack.get(trackOf.get(clip.song) ?? -1);
    if (!lines?.length) continue;
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]!;
      if (l.time < clip.from || l.time >= clip.to) continue;
      const srcEnd = Math.min(lines[i + 1]?.time ?? l.time + LINE_MAX, l.time + LINE_MAX, clip.to);
      const time = clip.at + playTime(clip.rate, clip.from, l.time);
      const end = clip.at + playTime(clip.rate, clip.from, srcEnd);
      // How loud the line is over its first couple of seconds.
      const probe = Math.min(end, time + 2);
      const vol =
        (laneAt(clip.vol, time) + laneAt(clip.vol, (time + probe) / 2) + laneAt(clip.vol, probe)) /
        3;
      if (vol < AUDIBLE) continue;
      placed.push({ time, end, text: l.text.trim(), song: clip.song, vol });
    }
  }
  // Overlapping songs: the clearly quieter one's lines go.
  const kept = placed.filter(
    (p) =>
      !placed.some(
        (q) => q.song !== p.song && q.vol > p.vol + 0.1 && q.time < p.end && p.time < q.end,
      ),
  );
  kept.sort((a, b) => a.time - b.time);
  const out: { time: number; text: string }[] = [];
  for (const [k, p] of kept.entries()) {
    const prev = out[out.length - 1];
    // The same line twice (a song's full mix and its vocals part together).
    if (prev && prev.text === p.text && p.time - prev.time < 0.5) continue;
    out.push({ time: p.time, text: p.text });
    const next = kept[k + 1];
    // A gap between sung parts shows as ♪ rather than the last line hanging on.
    if (p.text && (!next || next.time > p.end + 1)) out.push({ time: p.end, text: '' });
  }
  if (out.filter((l) => l.text).length < 4) return null;
  const head = title ? [`[ti:${title}]`, '[ar:musica]'] : [];
  return [...head, ...out.map((l) => `${stamp(l.time)}${l.text}`)].join('\n');
}

/**
 * Keeps a remix's lyrics in step with its songs' lyrics (songs may get lyrics after the remix was
 * made). Lyrics you wrote or added to the remix yourself are left alone.
 */
export async function syncRemixLyrics(db: Db, trackId: number): Promise<LyricsRow | null> {
  const current = await getLyrics(db, trackId);
  if (current && current.source !== 'generated') return current;
  const remix = await getRemixByTrack(db, trackId);
  if (!remix) return current;
  const linesByTrack = new Map<number, LyricLine[]>();
  for (const id of new Set(remix.plan.chapters.map((c) => c.trackId))) {
    const row = await getLyrics(db, id);
    if (!row?.synced) continue;
    const parsed = parseLyrics(row.content);
    if (parsed.synced) linesByTrack.set(id, parsed.lines);
  }
  const title = await db.get<{ title: string }>('SELECT title FROM tracks WHERE id = ?', [trackId]);
  const lrc = remixLyrics(remix.plan, linesByTrack, title?.title);
  if (!lrc) {
    // Its songs lost their lyrics: so does the remix.
    if (current) await removeLyrics(db, trackId, 'generated');
    return null;
  }
  if (lrc === current?.content) return current;
  await setLyrics(db, trackId, 'generated', lrc);
  return getLyrics(db, trackId);
}

/** After songs' lyrics change (added, edited, removed): the remixes they're in follow. */
export async function refreshRemixLyrics(db: Db, songIds: number[]): Promise<number> {
  const remixes = await remixesWithSongs(db, songIds);
  for (const id of remixes) await syncRemixLyrics(db, id);
  return remixes.length;
}
