import { ascii, type ByteSource, u32be, u32le } from '../lib/bytes';
import { id3v2Length } from './id3';
import { parseFrameHeader } from './mp3';
import type { AudioFormat } from './types';

/** How far past the tags MP3/AAC frames are looked for (some files pad before the audio). */
const FRAME_SCAN = 64 * 1024;

/**
 * Cheap check that a file holds audio in a container musica plays: RIFF/WAVE with fmt and data
 * chunks, FLAC with STREAMINFO, MP4 ftyp, or MPEG/ADTS frames (after any ID3 tags). Tags aren't
 * looked at, so valid audio with broken tags passes. Returns why the file isn't audio, or null.
 */
export async function audioProblem(src: ByteSource, hint?: AudioFormat): Promise<string | null> {
  if (src.size < 12) return 'Empty or too small to be audio';
  let skip = 0;
  // Stacked ID3v2 tags (as readMp3 allows).
  for (let i = 0; i < 3; i++) {
    const len = await id3v2Length(src, skip);
    if (!len) break;
    skip += len;
  }
  const b = await src.read(skip, 12);
  const magic = ascii(b, 0, 4);
  if (magic === 'RIFF' || magic === 'RF64')
    return ascii(b, 8, 4) === 'WAVE' ? wavProblem(src, skip) : 'Not a WAVE file';
  if (magic === 'fLaC') return flacProblem(src, skip);
  if (ascii(b, 4, 4) === 'ftyp') return u32be(b, 0) >= 8 ? null : 'Damaged MP4 file';
  if (await hasFrames(src, skip)) return null;
  if (hint === 'wav') return 'Not a WAVE file';
  if (hint === 'flac') return 'Not a FLAC file';
  if (hint === 'm4a') return 'Not an MP4/M4A file';
  return 'No audio found in the file';
}

/** RIFF chunks: needs a "fmt " chunk (16+ bytes) and a "data" chunk. */
async function wavProblem(src: ByteSource, start: number): Promise<string | null> {
  let o = start + 12;
  let fmt = false;
  for (let i = 0; i < 64 && o + 8 <= src.size; i++) {
    const h = await src.read(o, 8);
    if (h.length < 8) break;
    const id = ascii(h, 0, 4);
    const size = u32le(h, 4);
    if (id === 'fmt ') {
      if (size < 16) return 'Damaged WAVE file (bad format chunk)';
      fmt = true;
    } else if (id === 'data') {
      return fmt ? null : 'Damaged WAVE file (no format chunk)';
    }
    o += 8 + size + (size & 1);
  }
  return fmt ? 'Damaged WAVE file (no audio data)' : 'Damaged WAVE file (no format chunk)';
}

/** "fLaC" then a STREAMINFO block (type 0, 34 bytes). */
async function flacProblem(src: ByteSource, start: number): Promise<string | null> {
  const h = await src.read(start + 4, 4);
  if (h.length < 4) return 'Damaged FLAC file';
  const type = h[0]! & 0x7f;
  const len = (h[1]! << 16) | (h[2]! << 8) | h[3]!;
  return type === 0 && len === 34 && start + 8 + 34 <= src.size
    ? null
    : 'Damaged FLAC file (no stream info)';
}

/** MPEG audio: two consecutive valid frame headers (or one that ends the file), or ADTS frames. */
async function hasFrames(src: ByteSource, start: number): Promise<boolean> {
  const scan = await src.read(start, FRAME_SCAN);
  // ADTS (raw AAC) header: 12-bit sync, layer 00, a valid sample-rate index; its frame length.
  const adts = (o: number) => {
    if (o + 7 > scan.length || scan[o] !== 0xff || (scan[o + 1]! & 0xf6) !== 0xf0) return 0;
    const sr = (scan[o + 2]! >> 2) & 15;
    const len = ((scan[o + 3]! & 3) << 11) | (scan[o + 4]! << 3) | (scan[o + 5]! >> 5);
    return sr < 13 && len >= 7 ? len : 0;
  };
  // The frame is the file's last (before an optional 128-byte ID3v1 tag).
  const last = (end: number) => start + end <= src.size && start + end >= src.size - 128;
  for (let i = 0; i + 4 <= scan.length; i++) {
    if (scan[i] !== 0xff) continue;
    const h = parseFrameHeader(scan, i);
    if (h && (parseFrameHeader(scan, i + h.length) || last(i + h.length))) return true;
    const len = adts(i);
    if (len && (adts(i + len) || last(i + len))) return true;
  }
  return false;
}
