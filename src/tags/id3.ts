import { ascii, type ByteSource, syncsafe, u24be, u32be } from '../lib/bytes';
import { clean, decodeLatin1, decodeUtf16, decodeUtf8 } from '../lib/text';
import { resolveTcon } from './genres';
import { parseGainDb, type RawTags, parsePair, parseYear, splitGenres } from './types';

const MAX_TAG = 32 * 1024 * 1024;
/** Embedded pictures above this are skipped (and, in big tags, never read). */
export const MAX_PICTURE = 8 * 1024 * 1024;
/** Tags above this are read frame by frame instead of in one buffer. */
const STREAM_OVER = 2 * 1024 * 1024;

/** Returns total ID3v2 tag length at `offset` (header + body + footer), or 0 if absent. */
export async function id3v2Length(src: ByteSource, offset = 0): Promise<number> {
  const h = await src.read(offset, 10);
  if (h.length < 10 || ascii(h, 0, 3) !== 'ID3') return 0;
  const footer = h[3] === 4 && (h[5]! & 0x10) !== 0 ? 10 : 0;
  return 10 + syncsafe(h, 6) + footer;
}

function removeUnsync(b: Uint8Array): Uint8Array {
  const out = new Uint8Array(b.length);
  let j = 0;
  for (let i = 0; i < b.length; i++) {
    out[j++] = b[i]!;
    if (b[i] === 0xff && b[i + 1] === 0x00) i++;
  }
  return out.subarray(0, j);
}

function decodeText(enc: number, b: Uint8Array): string {
  switch (enc) {
    case 1:
      return decodeUtf16(b);
    case 2:
      return decodeUtf16(b, true);
    case 3:
      return decodeUtf8(b);
    default:
      return decodeLatin1(b);
  }
}

/** Finds the end of a NUL-terminated string in the given encoding. Returns [end, nextStart]. */
function termEnd(enc: number, b: Uint8Array, from: number): [number, number] {
  if (enc === 1 || enc === 2) {
    for (let i = from; i + 1 < b.length; i += 2)
      if (b[i] === 0 && b[i + 1] === 0) return [i, i + 2];
    return [b.length, b.length];
  }
  for (let i = from; i < b.length; i++) if (b[i] === 0) return [i, i + 1];
  return [b.length, b.length];
}

export function textValues(data: Uint8Array): string[] {
  if (data.length < 1) return [];
  const enc = data[0]!;
  const text = decodeText(enc, data.subarray(1));
  return text
    .split('\u0000')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** COMM / USLT: enc, lang(3), descriptor\0, text */
function langText(data: Uint8Array): { desc: string; text: string } | undefined {
  if (data.length < 5) return undefined;
  const enc = data[0]!;
  const [dEnd, tStart] = termEnd(enc, data, 4);
  return {
    desc: decodeText(enc, data.subarray(4, dEnd)),
    text: decodeText(enc, data.subarray(tStart)),
  };
}

function picture(
  id: string,
  data: Uint8Array,
): { type: number; mime: string; data: Uint8Array } | undefined {
  if (data.length < 4) return undefined;
  const enc = data[0]!;
  let mime: string;
  let p: number;
  if (id === 'PIC') {
    const fmt = ascii(data, 1, 3).toUpperCase();
    mime = fmt === 'PNG' ? 'image/png' : 'image/jpeg';
    p = 4;
  } else {
    let e = 1;
    while (e < data.length && data[e] !== 0) e++;
    mime = decodeLatin1(data.subarray(1, e)).toLowerCase() || 'image/jpeg';
    if (!mime.includes('/')) mime = mime === 'png' ? 'image/png' : 'image/jpeg';
    p = e + 1;
  }
  const type = data[p]!;
  const [, start] = termEnd(enc, data, p + 1);
  const img = data.subarray(start);
  if (img.length < 16) return undefined;
  // Some taggers lie about the mime type; sniff PNG magic.
  if (img[0] === 0x89 && img[1] === 0x50) mime = 'image/png';
  // A view into the tag; only the chosen picture is copied.
  return { type, mime, data: img };
}

const V22: Record<string, string> = {
  TT2: 'TIT2',
  TP1: 'TPE1',
  TP2: 'TPE2',
  TAL: 'TALB',
  TCO: 'TCON',
  TRK: 'TRCK',
  TPA: 'TPOS',
  TYE: 'TYER',
  TCM: 'TCOM',
  COM: 'COMM',
  ULT: 'USLT',
  PIC: 'PIC',
};

export interface Id3Frame {
  id: string;
  data: Uint8Array;
}

/** Frame payload after per-frame flags; undefined when the frame can't be read. */
function frameBody(ver: number, fFlags: number, data: Uint8Array): Uint8Array | undefined {
  if (ver === 4) {
    if (fFlags & 0x0c) return undefined; // compressed / encrypted
    let skip = 0;
    if (fFlags & 0x40) skip += 1;
    if (fFlags & 0x01) skip += 4;
    data = data.subarray(skip);
    if (fFlags & 0x02) data = removeUnsync(data);
  } else if (ver === 3) {
    if (fFlags & 0xc0) return undefined;
    if (fFlags & 0x20) data = data.subarray(1);
  }
  return data;
}

const FRAME_ID = /^[A-Z0-9]{3,4}$/;

/** Frame size at `p` (v2.4 falls back to a plain size when the syncsafe one overruns). */
function frameSize(h: Uint8Array, p: number, ver: number, at: number, bodyLen: number): number {
  if (ver === 2) return u24be(h, p + 3);
  if (ver !== 4) return u32be(h, p + 4);
  // Some v2.4 writers use non-syncsafe sizes; fall back if the syncsafe size overruns.
  const size = syncsafe(h, p + 4);
  return at + 10 + size > bodyLen ? u32be(h, p + 4) : size;
}

/** Splits an ID3v2 frame area (a tag body, or the sub-frames of a CHAP frame) into frames. */
export function parseFrames(body: Uint8Array, ver: number, start = 0): Id3Frame[] {
  const frames: Id3Frame[] = [];
  let p = start;
  const hdr = ver === 2 ? 6 : 10;
  while (p + hdr <= body.length) {
    const rawId = ascii(body, p, ver === 2 ? 3 : 4);
    if (!FRAME_ID.test(rawId)) break;
    const size = frameSize(body, p, ver, p, body.length);
    const fFlags = ver === 2 ? 0 : body[p + 9]!;
    const raw = body.subarray(p + hdr, p + hdr + size);
    p += hdr + size;
    if (size <= 0) continue;
    const data = frameBody(ver, fFlags, raw);
    if (data) frames.push({ id: ver === 2 ? (V22[rawId] ?? rawId) : rawId, data });
  }
  return frames;
}

/**
 * Like parseFrames over the tag body at `bodyAt`, but reads one frame at a time and never reads
 * pictures above MAX_PICTURE, so a tag holding huge artwork isn't loaded whole (v2.3/v2.4 only).
 */
async function streamFrames(
  src: ByteSource,
  bodyAt: number,
  bodyLen: number,
  ver: number,
  start: number,
): Promise<Id3Frame[]> {
  const frames: Id3Frame[] = [];
  let p = start;
  while (p + 10 <= bodyLen) {
    const h = await src.read(bodyAt + p, 10);
    if (h.length < 10) break;
    const id = ascii(h, 0, 4);
    if (!FRAME_ID.test(id)) break;
    const size = frameSize(h, 0, ver, p, bodyLen);
    const at = p + 10;
    p = at + size;
    if (size <= 0 || (id === 'APIC' && size > MAX_PICTURE)) continue;
    const raw = await src.read(bodyAt + at, Math.min(size, bodyLen - at));
    const data = frameBody(ver, h[9]!, raw);
    if (data) frames.push({ id, data });
  }
  return frames;
}

/** Loads the ID3v2 tag at `offset`: its total length, version and de-unsynchronized frames. */
export async function loadId3v2(
  src: ByteSource,
  offset = 0,
): Promise<{ len: number; ver: number; frames: Id3Frame[] } | { len: number; ver?: undefined }> {
  const len = await id3v2Length(src, offset);
  if (!len) return { len };
  if (len > STREAM_OVER) {
    const h = await src.read(offset, 14);
    const ver = h[3]!;
    const flags = h[5]!;
    // Whole-tag unsynchronisation (v2.2/v2.3) needs the whole body; v2.2 is rare and small.
    if (ver >= 3 && !(ver < 4 && flags & 0x80)) {
      let p = 0;
      if (flags & 0x40) p = ver === 3 ? u32be(h, 10) + 4 : syncsafe(h, 10);
      return { len, ver, frames: await streamFrames(src, offset + 10, len - 10, ver, p) };
    }
  }
  if (len > MAX_TAG) return { len };
  const all = await src.read(offset, len);
  const ver = all[3]!;
  const flags = all[5]!;
  let body = all.subarray(10, len);
  if (ver < 4 && flags & 0x80) body = removeUnsync(body);
  let p = 0;
  if (flags & 0x40 && ver >= 3) p = ver === 3 ? u32be(body, 0) + 4 : syncsafe(body, 0);
  return { len, ver, frames: parseFrames(body, ver, p) };
}

/** Parses an ID3v2.2/2.3/2.4 tag starting at `offset` into `tags` (only fills missing fields). */
export async function readId3v2(src: ByteSource, tags: RawTags, offset = 0): Promise<number> {
  const tag = await loadId3v2(src, offset);
  if (tag.ver === undefined) return tag.len;

  const genres: string[] = [];
  let bestPic: { type: number; mime: string; data: Uint8Array } | undefined;
  let year: number | undefined;

  for (const { id, data } of tag.frames) {
    switch (id) {
      case 'TIT2':
        tags.title ??= clean(textValues(data)[0]);
        break;
      case 'TPE1':
        tags.artist ??= clean(textValues(data).join(', '));
        break;
      case 'TPE2':
        tags.albumArtist ??= clean(textValues(data)[0]);
        break;
      case 'TALB':
        tags.album ??= clean(textValues(data)[0]);
        break;
      case 'TCOM':
        tags.composer ??= clean(textValues(data).join(', '));
        break;
      case 'TCON':
        for (const v of textValues(data)) genres.push(...resolveTcon(v));
        break;
      case 'TRCK': {
        const [n, t] = parsePair(textValues(data)[0]);
        tags.trackNo ??= n;
        tags.trackTotal ??= t;
        break;
      }
      case 'TPOS': {
        const [n, t] = parsePair(textValues(data)[0]);
        tags.discNo ??= n;
        tags.discTotal ??= t;
        break;
      }
      case 'TYER':
      case 'TDRC':
      case 'TORY':
      case 'TDOR':
        year ??= parseYear(textValues(data)[0]);
        break;
      case 'COMM': {
        const c = langText(data);
        if (c && !c.desc.startsWith('iTun')) tags.comment ??= clean(c.text);
        break;
      }
      case 'USLT': {
        const l = langText(data);
        tags.lyrics ??= clean(l?.text);
        break;
      }
      case 'TXXX': {
        // enc, description\0, value
        if (data.length < 3) break;
        const enc = data[0]!;
        const [dEnd, vStart] = termEnd(enc, data, 1);
        const desc = decodeText(enc, data.subarray(1, dEnd)).toUpperCase();
        const gain = parseGainDb(decodeText(enc, data.subarray(vStart)).replace(/\u0000/g, ''));
        if (gain === null) break;
        if (desc === 'REPLAYGAIN_TRACK_GAIN') (tags.replayGain ??= {}).track ??= gain;
        else if (desc === 'REPLAYGAIN_ALBUM_GAIN') (tags.replayGain ??= {}).album ??= gain;
        break;
      }
      case 'APIC':
      case 'PIC': {
        if (data.length > MAX_PICTURE) break;
        const pic = picture(id, data);
        if (pic && (!bestPic || (pic.type === 3 && bestPic.type !== 3))) bestPic = pic;
        break;
      }
    }
  }
  if (genres.length && !tags.genres.length) tags.genres = splitGenres(genres);
  tags.year ??= year;
  // Copied so the (possibly large) tag buffer can be freed.
  if (bestPic && !tags.picture) tags.picture = { mime: bestPic.mime, data: bestPic.data.slice() };
  return tag.len;
}

/** Reads a trailing ID3v1 tag (fallback only). Returns true when present. */
export async function readId3v1(src: ByteSource, tags: RawTags): Promise<boolean> {
  if (src.size < 128) return false;
  const b = await src.read(src.size - 128, 128);
  if (ascii(b, 0, 3) !== 'TAG') return false;
  const str = (o: number, l: number) =>
    clean(decodeLatin1(b.subarray(o, o + l)).split('\u0000')[0]);
  tags.title ??= str(3, 30);
  tags.artist ??= str(33, 30);
  tags.album ??= str(63, 30);
  tags.year ??= parseYear(str(93, 4));
  if (b[125] === 0 && b[126]! > 0) tags.trackNo ??= b[126];
  if (!tags.genres.length && b[127]! < 192) {
    const g = resolveTcon(String(b[127]));
    if (g.length) tags.genres = g;
  }
  return true;
}
