import { ascii, type ByteSource, u16be, u32be, u64be } from '../lib/bytes';
import { decodeUtf8 } from '../lib/text';
import { genreByIndex } from './genres';
import { type RawTags, parseYear, splitGenres } from './types';

export interface Atom {
  type: string;
  start: number; // content start (after header)
  end: number;
}

export function* atoms(b: Uint8Array, from: number, to: number): Generator<Atom> {
  let p = from;
  while (p + 8 <= to) {
    let size = u32be(b, p);
    const type = ascii(b, p + 4, 4);
    let hdr = 8;
    if (size === 1) {
      size = u64be(b, p + 8);
      hdr = 16;
    } else if (size === 0) size = to - p;
    if (size < hdr || p + size > to) return;
    yield { type, start: p + hdr, end: p + size };
    p += size;
  }
}

export const child = (b: Uint8Array, parent: Atom, type: string, skip = 0) => {
  for (const a of atoms(b, parent.start + skip, parent.end)) if (a.type === type) return a;
  return undefined;
};

/** Reads the `moov` atom without loading `mdat` (which can be anywhere in the file). */
export async function findMoov(src: ByteSource): Promise<Uint8Array | undefined> {
  let p = 0;
  for (let guard = 0; guard < 64 && p + 8 <= src.size; guard++) {
    const h = await src.read(p, 16);
    let size = u32be(h, 0);
    const type = ascii(h, 4, 4);
    if (size === 1) size = u64be(h, 8);
    else if (size === 0) size = src.size - p;
    if (size < 8) return undefined;
    if (type === 'moov') return src.read(p, Math.min(size, 64 * 1024 * 1024));
    p += size;
  }
  return undefined;
}

export async function readMp4(src: ByteSource, tags: RawTags): Promise<void> {
  const moovBytes = await findMoov(src);
  if (!moovBytes) throw new Error('No moov atom');
  const b = moovBytes;
  const moov: Atom = { type: 'moov', start: 8, end: b.length };

  const mvhd = child(b, moov, 'mvhd');
  if (mvhd) {
    const v = b[mvhd.start]!;
    const timescale = u32be(b, mvhd.start + (v === 1 ? 20 : 12));
    const duration = v === 1 ? u64be(b, mvhd.start + 24) : u32be(b, mvhd.start + 16);
    if (timescale > 0) tags.duration = duration / timescale;
  }
  const trak = child(b, moov, 'trak');
  const stsd = trak && findPath(b, trak, ['mdia', 'minf', 'stbl', 'stsd']);
  if (stsd) {
    // stsd: version/flags(4) count(4) then sample entry: size(4) type(4) reserved(6) refIdx(2) ...
    const e = stsd.start + 8;
    tags.channels = u16be(b, e + 8 + 16);
    tags.sampleRate = u16be(b, e + 8 + 24);
  }

  const udta = child(b, moov, 'udta');
  const meta = udta && child(b, udta, 'meta');
  // `meta` is a full atom (4 bytes version/flags) except in some QuickTime files.
  const ilst = meta && (child(b, meta, 'ilst', 4) ?? child(b, meta, 'ilst'));
  if (ilst) {
    const genres: string[] = [];
    for (const item of atoms(b, ilst.start, ilst.end)) {
      const data = child(b, item, 'data');
      if (!data) continue;
      const kind = u32be(b, data.start) & 0xffffff;
      const v = b.subarray(data.start + 8, data.end);
      const str = () => decodeUtf8(v).trim() || undefined;
      switch (item.type) {
        case '\u00a9nam':
          tags.title ??= str();
          break;
        case '\u00a9ART':
          tags.artist ??= str();
          break;
        case 'aART':
          tags.albumArtist ??= str();
          break;
        case '\u00a9alb':
          tags.album ??= str();
          break;
        case '\u00a9wrt':
          tags.composer ??= str();
          break;
        case '\u00a9cmt':
          tags.comment ??= str();
          break;
        case '\u00a9lyr':
          tags.lyrics ??= str();
          break;
        case '\u00a9day':
          tags.year ??= parseYear(str());
          break;
        case '\u00a9gen': {
          const g = str();
          if (g) genres.push(g);
          break;
        }
        case 'gnre': {
          const g = genreByIndex(u16be(v, 0) - 1);
          if (g) genres.push(g);
          break;
        }
        case 'trkn':
          if (v.length >= 6) {
            tags.trackNo ??= u16be(v, 2) || undefined;
            tags.trackTotal ??= u16be(v, 4) || undefined;
          }
          break;
        case 'disk':
          if (v.length >= 6) {
            tags.discNo ??= u16be(v, 2) || undefined;
            tags.discTotal ??= u16be(v, 4) || undefined;
          }
          break;
        case 'covr':
          if (!tags.picture && v.length > 16)
            tags.picture = {
              mime: kind === 14 || (v[0] === 0x89 && v[1] === 0x50) ? 'image/png' : 'image/jpeg',
              data: v.slice(),
            };
          break;
      }
    }
    if (genres.length && !tags.genres.length) tags.genres = splitGenres(genres);
  }
  if (tags.duration) tags.bitrate = Math.round((src.size * 8) / tags.duration / 1000);
}

export function findPath(b: Uint8Array, from: Atom, path: string[]): Atom | undefined {
  let cur: Atom | undefined = from;
  for (const t of path) {
    cur = cur && child(b, cur, t);
    if (!cur) return undefined;
  }
  return cur;
}
