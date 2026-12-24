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

const MAX_MOOV = 64 * 1024 * 1024;

/** Atoms in the file between `from` and `to`, read header by header. */
async function* fileAtoms(
  src: ByteSource,
  from: number,
  to: number,
): AsyncGenerator<Atom & { at: number }> {
  let p = from;
  for (let guard = 0; guard < 256 && p + 8 <= to; guard++) {
    const h = await src.read(p, 16);
    if (h.length < 8) return;
    let size = u32be(h, 0);
    const type = ascii(h, 4, 4);
    let hdr = 8;
    if (size === 1) {
      if (h.length < 16) return;
      size = u64be(h, 8);
      hdr = 16;
    } else if (size === 0) size = to - p;
    if (size < hdr || p + size > to) return;
    yield { type, start: p + hdr, end: p + size, at: p };
    p += size;
  }
}

async function fileChild(src: ByteSource, parent: Atom, type: string): Promise<Atom | undefined> {
  for await (const a of fileAtoms(src, parent.start, parent.end)) if (a.type === type) return a;
  return undefined;
}

/** The top-level `moov` atom (without loading `mdat`, which can be anywhere in the file). */
async function locateMoov(src: ByteSource): Promise<(Atom & { at: number }) | undefined> {
  let n = 0;
  for await (const a of fileAtoms(src, 0, src.size)) {
    if (a.type === 'moov') return a;
    if (++n >= 64) break;
  }
  return undefined;
}

/** Reads an atom's content (capped) as its own buffer, with an Atom spanning it. */
async function load(src: ByteSource, a: Atom, cap: number): Promise<[Uint8Array, Atom]> {
  const b = await src.read(a.start, Math.min(a.end - a.start, cap));
  return [b, { type: a.type, start: 0, end: b.length }];
}

/** Reads the whole `moov` atom (header included). */
export async function findMoov(src: ByteSource): Promise<Uint8Array | undefined> {
  const moov = await locateMoov(src);
  if (!moov) return undefined;
  return src.read(moov.at, Math.min(moov.end - moov.at, MAX_MOOV));
}

/**
 * Reads tags from only the parts of `moov` they live in (`mvhd`, the first track's `stsd`,
 * `udta`); the sample tables in `trak` can be tens of MB for long audiobooks and podcasts.
 */
export async function readMp4(src: ByteSource, tags: RawTags): Promise<void> {
  const moov = await locateMoov(src);
  if (!moov) throw new Error('No moov atom');
  let mvhdAt: Atom | undefined;
  let trak: Atom | undefined;
  let udtaAt: Atom | undefined;
  for await (const a of fileAtoms(src, moov.start, moov.end)) {
    if (a.type === 'mvhd') mvhdAt ??= a;
    else if (a.type === 'trak') trak ??= a;
    else if (a.type === 'udta') udtaAt ??= a;
  }

  if (mvhdAt) {
    const [m, mvhd] = await load(src, mvhdAt, 256);
    const v = m[mvhd.start]!;
    const timescale = u32be(m, mvhd.start + (v === 1 ? 20 : 12));
    const duration = v === 1 ? u64be(m, mvhd.start + 24) : u32be(m, mvhd.start + 16);
    if (timescale > 0) tags.duration = duration / timescale;
  }
  let stsdAt: Atom | undefined = trak;
  for (const t of ['mdia', 'minf', 'stbl', 'stsd'])
    stsdAt = stsdAt && (await fileChild(src, stsdAt, t));
  if (stsdAt) {
    const [sb, stsd] = await load(src, stsdAt, 256);
    // stsd: version/flags(4) count(4) then sample entry: size(4) type(4) reserved(6) refIdx(2) ...
    const e = stsd.start + 8;
    tags.channels = u16be(sb, e + 8 + 16);
    tags.sampleRate = u16be(sb, e + 8 + 24);
  }

  if (!udtaAt) return finish(src, tags);
  const [b, udta] = await load(src, udtaAt, MAX_MOOV);
  const meta = child(b, udta, 'meta');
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
  finish(src, tags);
}

function finish(src: ByteSource, tags: RawTags) {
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
