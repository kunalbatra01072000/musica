import { Inflate } from 'fflate';

import { type ByteSource, u16le, u32le } from '../lib/bytes';
import { decodeLatin1, decodeUtf8 } from '../lib/text';

export interface ZipEntry {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array, crc = 0): number {
  let c = ~crc >>> 0;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return ~c >>> 0;
}

/**
 * Reads the central directory (authoritative sizes/CRCs). Unlike streaming unzip this never
 * misinterprets file contents as headers and rejects truncated archives.
 */
export async function readCentralDirectory(src: ByteSource): Promise<ZipEntry[]> {
  const tailLen = Math.min(src.size, 22 + 0xffff);
  const tail = await src.read(src.size - tailLen, tailLen);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (u32le(tail, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Backup file is incomplete or not a zip');
  const count = u16le(tail, eocd + 10);
  const cdSize = u32le(tail, eocd + 12);
  const cdOffset = u32le(tail, eocd + 16);
  if (cdOffset + cdSize > src.size) throw new Error('Backup file is truncated');
  const cd = await src.read(cdOffset, cdSize);
  const entries: ZipEntry[] = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (u32le(cd, p) !== 0x02014b50) throw new Error('Corrupt zip directory');
    const flags = u16le(cd, p + 8);
    const nameLen = u16le(cd, p + 28);
    const extraLen = u16le(cd, p + 30);
    const commentLen = u16le(cd, p + 32);
    const nameBytes = cd.subarray(p + 46, p + 46 + nameLen);
    entries.push({
      name: flags & 0x800 ? decodeUtf8(nameBytes) : decodeLatin1(nameBytes),
      method: u16le(cd, p + 10),
      crc: u32le(cd, p + 16),
      compressedSize: u32le(cd, p + 20),
      size: u32le(cd, p + 24),
      localOffset: u32le(cd, p + 42),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** Streams one entry's decompressed bytes into `sink`, verifying size and CRC-32. */
export async function extractEntry(
  src: ByteSource,
  entry: ZipEntry,
  sink: (chunk: Uint8Array) => void,
  chunkSize = 512 * 1024,
): Promise<void> {
  const lh = await src.read(entry.localOffset, 30);
  if (u32le(lh, 0) !== 0x04034b50) throw new Error(`Corrupt entry ${entry.name}`);
  const start = entry.localOffset + 30 + u16le(lh, 26) + u16le(lh, 28);
  if (start + entry.compressedSize > src.size) throw new Error(`Truncated entry ${entry.name}`);

  let crc = 0;
  let written = 0;
  const out = (d: Uint8Array) => {
    if (!d.length) return;
    crc = crc32(d, crc);
    written += d.length;
    sink(d);
  };
  let inflate: Inflate | null = null;
  if (entry.method === 8) {
    inflate = new Inflate();
    inflate.ondata = (d) => out(d);
  } else if (entry.method !== 0) throw new Error(`Unsupported compression in ${entry.name}`);

  let off = 0;
  if (entry.compressedSize === 0) inflate?.push(new Uint8Array(0), true);
  while (off < entry.compressedSize) {
    const chunk = await src.read(start + off, Math.min(chunkSize, entry.compressedSize - off));
    if (!chunk.length) throw new Error(`Truncated entry ${entry.name}`);
    off += chunk.length;
    if (inflate) inflate.push(chunk, off >= entry.compressedSize);
    else out(chunk);
  }
  if (written !== entry.size || crc !== entry.crc) throw new Error(`Backup entry ${entry.name} is corrupt`);
}
