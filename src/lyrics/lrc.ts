export interface LyricLine {
  /** seconds */
  time: number;
  text: string;
}

export interface ParsedLyrics {
  synced: boolean;
  lines: LyricLine[];
  /** Plain text for unsynced lyrics (or the synced text joined). */
  text: string;
}

const TIME_TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const META_TAG = /^\[(ar|ti|al|au|by|length|re|ve|#|offset):(.*)\]$/i;

/** Parses LRC (incl. multiple time tags per line, [offset:], enhanced <mm:ss.xx> word tags). */
export function parseLyrics(raw: string): ParsedLyrics {
  const content = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines: LyricLine[] = [];
  let offsetMs = 0;
  let timed = 0;

  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const meta = line.match(META_TAG);
    if (meta) {
      if (meta[1]!.toLowerCase() === 'offset') offsetMs = parseInt(meta[2]!.trim(), 10) || 0;
      continue;
    }
    const times: number[] = [];
    TIME_TAG.lastIndex = 0;
    let m: RegExpExecArray | null;
    let lastEnd = 0;
    while ((m = TIME_TAG.exec(line)) && m.index === lastEnd) {
      const frac = m[3] ? parseInt(m[3], 10) / 10 ** m[3].length : 0;
      times.push(parseInt(m[1]!, 10) * 60 + parseInt(m[2]!, 10) + frac);
      lastEnd = TIME_TAG.lastIndex;
    }
    const text = line
      .slice(lastEnd)
      .replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (times.length) {
      timed++;
      for (const t of times) lines.push({ time: Math.max(0, t - offsetMs / 1000), text });
    } else {
      lines.push({ time: -1, text });
    }
  }

  const synced = timed > 0 && timed >= lines.filter((l) => l.time < 0).length;
  if (synced) {
    const syncedLines = lines.filter((l) => l.time >= 0).sort((a, b) => a.time - b.time);
    return { synced: true, lines: syncedLines, text: syncedLines.map((l) => l.text).join('\n') };
  }
  const text = content
    .split('\n')
    .map((l) => l.replace(TIME_TAG, '').trim())
    .filter((l) => !META_TAG.test(l))
    .join('\n')
    .trim();
  return { synced: false, lines: [], text };
}

/** Index of the line active at time `t` (binary search), or -1 before the first line. */
export function activeLineIndex(lines: LyricLine[], t: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid]!.time <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}
