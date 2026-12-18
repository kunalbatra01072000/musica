import { ascii, type ByteSource, u32be } from '../lib/bytes';
import { id3v2Length, readId3v1, readId3v2 } from './id3';
import type { RawTags } from './types';

const BITRATES: Record<string, number[]> = {
  '1-1': [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  '1-2': [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  '1-3': [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  '2-1': [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  '2-2': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  '2-3': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const RATES: Record<number, number[]> = {
  3: [44100, 48000, 32000], // MPEG1
  2: [22050, 24000, 16000], // MPEG2
  0: [11025, 12000, 8000], // MPEG2.5
};

export interface FrameHeader {
  version: 1 | 2; // 2 covers MPEG2 and 2.5
  layer: 1 | 2 | 3;
  bitrate: number; // kbps
  sampleRate: number;
  channels: number;
  length: number; // bytes
  samples: number;
}

export function parseFrameHeader(b: Uint8Array, o: number): FrameHeader | undefined {
  if (o + 4 > b.length) return undefined;
  if (b[o] !== 0xff || (b[o + 1]! & 0xe0) !== 0xe0) return undefined;
  const verBits = (b[o + 1]! >> 3) & 3;
  const layerBits = (b[o + 1]! >> 1) & 3;
  const brIdx = (b[o + 2]! >> 4) & 15;
  const srIdx = (b[o + 2]! >> 2) & 3;
  const pad = (b[o + 2]! >> 1) & 1;
  const chMode = (b[o + 3]! >> 6) & 3;
  if (verBits === 1 || layerBits === 0 || brIdx === 0 || brIdx === 15 || srIdx === 3) return undefined;
  const version = verBits === 3 ? 1 : 2;
  const layer = (4 - layerBits) as 1 | 2 | 3;
  const bitrate = BITRATES[`${version}-${layer}`]![brIdx]!;
  const sampleRate = RATES[verBits]![srIdx]!;
  const samples = layer === 1 ? 384 : layer === 2 || version === 1 ? 1152 : 576;
  const length =
    layer === 1
      ? Math.floor((12 * bitrate * 1000) / sampleRate + pad) * 4
      : Math.floor(((samples / 8) * bitrate * 1000) / sampleRate) + pad;
  return { version, layer, bitrate, sampleRate, channels: chMode === 3 ? 1 : 2, length, samples };
}

/** Parses tags and estimates duration of an MP3 (or raw AAC with ID3) file. */
export async function readMp3(src: ByteSource, tags: RawTags): Promise<void> {
  // Some files have multiple stacked ID3v2 tags.
  let start = 0;
  for (let i = 0; i < 3; i++) {
    const len = await readId3v2(src, tags, start);
    if (!len) break;
    start += len;
  }
  const hasV1 = await readId3v1(src, tags);
  const audioEnd = src.size - (hasV1 ? 128 : 0);

  const scan = await src.read(start, 128 * 1024);
  for (let i = 0; i + 4 < scan.length; i++) {
    const h = parseFrameHeader(scan, i);
    if (!h) continue;
    const next = parseFrameHeader(scan, i + h.length);
    if (!next && i + h.length + 4 < scan.length) continue;
    tags.sampleRate ??= h.sampleRate;
    tags.channels ??= h.channels;

    const sideInfo = h.version === 1 ? (h.channels === 1 ? 17 : 32) : h.channels === 1 ? 9 : 17;
    const x = i + 4 + sideInfo;
    const tagId = ascii(scan, x, 4);
    let frames: number | undefined;
    if (tagId === 'Xing' || tagId === 'Info') {
      const flags = u32be(scan, x + 4);
      if (flags & 1) frames = u32be(scan, x + 8);
    } else if (ascii(scan, i + 36, 4) === 'VBRI') {
      frames = u32be(scan, i + 36 + 14);
    }
    const audioBytes = audioEnd - (start + i);
    if (frames && frames > 0) {
      tags.duration = (frames * h.samples) / h.sampleRate;
      tags.bitrate = Math.round((audioBytes * 8) / tags.duration / 1000);
    } else {
      tags.bitrate = h.bitrate;
      tags.duration = (audioBytes * 8) / (h.bitrate * 1000);
    }
    return;
  }
}

export { id3v2Length };
