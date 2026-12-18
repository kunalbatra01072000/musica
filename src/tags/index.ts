import { ascii, type ByteSource } from '../lib/bytes';
import { readFlac } from './flac';
import { id3v2Length } from './id3';
import { readMp3 } from './mp3';
import { readMp4 } from './mp4';
import { type AudioFormat, emptyTags, type RawTags } from './types';
import { readWav } from './wav';

export * from './types';

/** Sniffs the container from magic bytes; falls back to the extension-derived format. */
export async function sniffFormat(src: ByteSource, hint?: AudioFormat): Promise<AudioFormat | undefined> {
  const skip = await id3v2Length(src, 0);
  const b = await src.read(skip, 12);
  if (ascii(b, 0, 4) === 'fLaC') return 'flac';
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WAVE') return 'wav';
  if (ascii(b, 4, 4) === 'ftyp') return 'm4a';
  if (b[0] === 0xff && (b[1]! & 0xf6) === 0xf0) return 'aac'; // ADTS
  if (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0) return 'mp3';
  return hint;
}

/** Reads tags, artwork, lyrics and stream info. Never throws for malformed tags. */
export async function readTags(src: ByteSource, hint?: AudioFormat): Promise<{ format?: AudioFormat; tags: RawTags }> {
  const tags = emptyTags();
  const format = await sniffFormat(src, hint);
  try {
    switch (format) {
      case 'flac':
        await readFlac(src, tags);
        break;
      case 'm4a':
        await readMp4(src, tags);
        break;
      case 'wav':
        await readWav(src, tags);
        break;
      case 'mp3':
      case 'aac':
        await readMp3(src, tags);
        break;
    }
  } catch {
    // Partial tags are still useful; the file is imported with filename-based metadata.
  }
  return { format, tags };
}
