import { type ByteSource, u16be, u32be, u64be } from '../lib/bytes';
import { decodeLatin1, decodeUtf16, decodeUtf8 } from '../lib/text';
import { loadId3v2, parseFrames, textValues } from './id3';
import { type Atom, atoms, child, findMoov, findPath } from './mp4';
import type { AudioFormat } from './types';

export interface Chapter {
  /** seconds */
  start: number;
  title: string;
}

const MAX_CHAPTERS = 2000;

function tidy(chapters: Chapter[]): Chapter[] {
  const sorted = chapters
    .filter((c) => Number.isFinite(c.start) && c.start >= 0)
    .sort((a, b) => a.start - b.start)
    .slice(0, MAX_CHAPTERS);
  // A single chapter isn't navigation.
  if (sorted.length < 2) return [];
  return sorted.map((c, i) => ({ start: c.start, title: c.title.trim() || `Chapter ${i + 1}` }));
}

// ---------- ID3 CHAP (MP3 audiobooks / podcasts) ----------

async function id3Chapters(src: ByteSource): Promise<Chapter[]> {
  const tag = await loadId3v2(src, 0);
  if (tag.ver === undefined || tag.ver < 3) return [];
  const out: Chapter[] = [];
  for (const f of tag.frames) {
    if (f.id !== 'CHAP') continue;
    const d = f.data;
    let p = 0;
    while (p < d.length && d[p] !== 0) p++;
    const elementId = decodeLatin1(d.subarray(0, p));
    p++;
    if (p + 16 > d.length) continue;
    const startMs = u32be(d, p);
    const sub = parseFrames(d, tag.ver, p + 16);
    const tit2 = sub.find((s) => s.id === 'TIT2');
    out.push({ start: startMs / 1000, title: (tit2 && textValues(tit2.data)[0]) || elementId });
  }
  return out;
}

// ---------- MP4 ----------

/** Nero `chpl` atom in moov/udta. */
function neroChapters(b: Uint8Array, moov: Atom): Chapter[] {
  const chpl = findPath(b, moov, ['udta', 'chpl']);
  if (!chpl) return [];
  let p = chpl.start;
  const version = b[p]!;
  p += 4 + (version ? 4 : 0);
  const count = b[p++]!;
  const out: Chapter[] = [];
  for (let i = 0; i < count && p + 9 <= chpl.end; i++) {
    const start = u64be(b, p) / 1e7;
    const len = b[p + 8]!;
    const title = decodeUtf8(b.subarray(p + 9, Math.min(chpl.end, p + 9 + len)));
    p += 9 + len;
    out.push({ start, title });
  }
  return out;
}

const trackId = (b: Uint8Array, trak: Atom) => {
  const tkhd = child(b, trak, 'tkhd');
  if (!tkhd) return -1;
  return u32be(b, tkhd.start + (b[tkhd.start] === 1 ? 20 : 12));
};

/** QuickTime chapter track: a text track referenced by another track's `tref/chap`. */
async function qtChapters(src: ByteSource, b: Uint8Array, moov: Atom): Promise<Chapter[]> {
  const traks = [...atoms(b, moov.start, moov.end)].filter((a) => a.type === 'trak');
  const chapIds = new Set<number>();
  for (const t of traks) {
    const chap = findPath(b, t, ['tref', 'chap']);
    if (chap) for (let p = chap.start; p + 4 <= chap.end; p += 4) chapIds.add(u32be(b, p));
  }
  const trak = traks.find((t) => chapIds.has(trackId(b, t)));
  if (!trak) return [];

  const mdhd = findPath(b, trak, ['mdia', 'mdhd']);
  const stbl = findPath(b, trak, ['mdia', 'minf', 'stbl']);
  if (!mdhd || !stbl) return [];
  const timescale = u32be(b, mdhd.start + (b[mdhd.start] === 1 ? 20 : 12));
  const stts = child(b, stbl, 'stts');
  const stsz = child(b, stbl, 'stsz');
  const stsc = child(b, stbl, 'stsc');
  const stco = child(b, stbl, 'stco');
  const co64 = child(b, stbl, 'co64');
  if (!timescale || !stts || !stsz || !stsc || (!stco && !co64)) return [];

  // Sample start times.
  const starts: number[] = [];
  let t = 0;
  for (let i = 0, n = u32be(b, stts.start + 4); i < n; i++) {
    const count = u32be(b, stts.start + 8 + i * 8);
    const delta = u32be(b, stts.start + 12 + i * 8);
    for (let j = 0; j < count && starts.length < MAX_CHAPTERS; j++) {
      starts.push(t / timescale);
      t += delta;
    }
  }
  // Sample sizes.
  const fixed = u32be(b, stsz.start + 4);
  const sampleCount = Math.min(u32be(b, stsz.start + 8), MAX_CHAPTERS);
  const size = (i: number) => fixed || u32be(b, stsz.start + 12 + i * 4);
  // Chunk offsets.
  const chunkOffsets: number[] = [];
  if (co64)
    for (let i = 0, n = u32be(b, co64.start + 4); i < n; i++) chunkOffsets.push(u64be(b, co64.start + 8 + i * 8));
  else for (let i = 0, n = u32be(b, stco!.start + 4); i < n; i++) chunkOffsets.push(u32be(b, stco!.start + 8 + i * 4));
  // Sample → chunk mapping.
  const runs: { first: number; perChunk: number }[] = [];
  for (let i = 0, n = u32be(b, stsc.start + 4); i < n; i++)
    runs.push({ first: u32be(b, stsc.start + 8 + i * 12), perChunk: u32be(b, stsc.start + 12 + i * 12) });

  const out: Chapter[] = [];
  let sample = 0;
  for (let c = 0; c < chunkOffsets.length && sample < sampleCount; c++) {
    const run = [...runs].reverse().find((r) => r.first <= c + 1);
    let offset = chunkOffsets[c]!;
    for (let k = 0; k < (run?.perChunk ?? 1) && sample < sampleCount; k++, sample++) {
      const len = size(sample);
      if (len >= 2 && len < 4096) {
        const s = await src.read(offset, len);
        const textLen = Math.min(u16be(s, 0), s.length - 2);
        const text = s.subarray(2, 2 + textLen);
        const hasBom = (text[0] === 0xfe && text[1] === 0xff) || (text[0] === 0xff && text[1] === 0xfe);
        const title = hasBom ? decodeUtf16(text) : decodeUtf8(text);
        out.push({ start: starts[sample] ?? 0, title });
      }
      offset += len;
    }
  }
  return out;
}

async function mp4Chapters(src: ByteSource): Promise<Chapter[]> {
  const b = await findMoov(src);
  if (!b) return [];
  const moov: Atom = { type: 'moov', start: 8, end: b.length };
  const qt = await qtChapters(src, b, moov);
  return qt.length >= 2 ? qt : neroChapters(b, moov);
}

/** Reads chapter markers (ID3 CHAP, MP4 chapter track or Nero chpl). Never throws. */
export async function readChapters(src: ByteSource, format?: AudioFormat): Promise<Chapter[]> {
  try {
    if (format === 'm4a') return tidy(await mp4Chapters(src));
    if (format === 'mp3' || format === 'aac') return tidy(await id3Chapters(src));
  } catch {
    // Chapters are a nicety; a malformed file just has none.
  }
  return [];
}

/** Index of the chapter playing at `t`, or -1. */
export function chapterAt(chapters: Chapter[], t: number): number {
  let ans = -1;
  for (let i = 0; i < chapters.length; i++) {
    if (chapters[i]!.start <= t + 0.25) ans = i;
    else break;
  }
  return ans;
}
