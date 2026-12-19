import { parseLyrics } from './lrc';

export interface EditLine {
  /** seconds, or null while not synced yet */
  time: number | null;
  text: string;
}

/** "[mm:ss.xx]" */
export function timeTag(t: number): string {
  const cs = Math.max(0, Math.round(t * 100));
  const m = Math.floor(cs / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  return `[${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}]`;
}

/** Plain text → editable lines (blank lines dropped, whitespace tidied). */
export function linesFromText(text: string): EditLine[] {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/g, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .map((text) => ({ time: null, text }));
}

/** Existing lyrics (synced or plain) → editable lines. */
export function linesFromLyrics(content: string): EditLine[] {
  const p = parseLyrics(content);
  if (p.synced) return p.lines.map((l) => ({ time: l.time, text: l.text }));
  return linesFromText(p.text);
}

export const textOf = (lines: EditLine[]) => lines.map((l) => l.text).join('\n');

/** Keeps timestamps in order: a line can't start before the one above it. */
export function stamp(lines: EditLine[], index: number, time: number): EditLine[] {
  if (index < 0 || index >= lines.length) return lines;
  let prev = -1;
  for (let i = index - 1; i >= 0; i--) {
    const t = lines[i]!.time;
    if (t !== null) {
      prev = t;
      break;
    }
  }
  const t = Math.max(time, prev + 0.05, 0);
  return lines.map((l, i) => (i === index ? { ...l, time: Math.round(t * 100) / 100 } : l));
}

export function nudge(lines: EditLine[], index: number, delta: number): EditLine[] {
  const cur = lines[index]?.time;
  if (cur === null || cur === undefined) return lines;
  return lines.map((l, i) => (i === index ? { ...l, time: Math.max(0, Math.round((cur + delta) * 100) / 100) } : l));
}

export const syncedCount = (lines: EditLine[]) => lines.filter((l) => l.time !== null).length;

/**
 * Writes LRC. Unsynced lines inherit the previous line's time so their order is kept; when
 * nothing is synced the result is plain text.
 */
export function toLrc(lines: EditLine[], meta: { title?: string; artist?: string | null; album?: string | null } = {}): string {
  if (!syncedCount(lines)) return textOf(lines);
  const head = [
    meta.title ? `[ti:${meta.title}]` : null,
    meta.artist ? `[ar:${meta.artist}]` : null,
    meta.album ? `[al:${meta.album}]` : null,
    '[by:musica]',
  ].filter(Boolean);
  let last = 0;
  const body = lines.map((l) => {
    const t = l.time ?? last;
    last = t;
    return `${timeTag(t)}${l.text}`;
  });
  return [...head, ...body].join('\n');
}

/** Index of the line playing at `t` among synced lines, or -1. */
export function activeEditIndex(lines: EditLine[], t: number): number {
  let ans = -1;
  for (let i = 0; i < lines.length; i++) {
    const lt = lines[i]!.time;
    if (lt !== null && lt <= t) ans = i;
  }
  return ans;
}
