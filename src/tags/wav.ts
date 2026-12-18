import { ascii, type ByteSource, u16le, u32le } from '../lib/bytes';
import { clean, decodeLatin1, decodeUtf8 } from '../lib/text';
import { readId3v2 } from './id3';
import { type RawTags, parsePair, parseYear, splitGenres } from './types';

function infoText(b: Uint8Array): string | undefined {
  // INFO strings are nominally Latin-1 but usually UTF-8 in practice.
  const s = decodeUtf8(b);
  return clean(s.includes('\ufffd') ? decodeLatin1(b) : s)?.replace(/\u0000.*$/, '');
}

export async function readWav(src: ByteSource, tags: RawTags): Promise<void> {
  const h = await src.read(0, 12);
  if (ascii(h, 0, 4) !== 'RIFF' || ascii(h, 8, 4) !== 'WAVE') throw new Error('Not a WAV file');
  let p = 12;
  let byteRate = 0;
  let dataSize = 0;
  for (let guard = 0; guard < 256 && p + 8 <= src.size; guard++) {
    const ch = await src.read(p, 8);
    const id = ascii(ch, 0, 4);
    const size = u32le(ch, 4);
    const body = p + 8;
    if (id === 'fmt ') {
      const f = await src.read(body, Math.min(size, 40));
      tags.channels = u16le(f, 2);
      tags.sampleRate = u32le(f, 4);
      byteRate = u32le(f, 8);
    } else if (id === 'data') {
      dataSize = Math.min(size, src.size - body);
    } else if (id === 'LIST') {
      const list = await src.read(body, Math.min(size, 1024 * 1024));
      if (ascii(list, 0, 4) === 'INFO') {
        let q = 4;
        while (q + 8 <= list.length) {
          const sid = ascii(list, q, 4);
          const slen = u32le(list, q + 4);
          const v = infoText(list.subarray(q + 8, q + 8 + slen));
          switch (sid) {
            case 'INAM':
              tags.title ??= v;
              break;
            case 'IART':
              tags.artist ??= v;
              break;
            case 'IPRD':
              tags.album ??= v;
              break;
            case 'IGNR':
              if (v && !tags.genres.length) tags.genres = splitGenres([v]);
              break;
            case 'ICRD':
              tags.year ??= parseYear(v);
              break;
            case 'ICMT':
              tags.comment ??= v;
              break;
            case 'ITRK':
            case 'IPRT':
              tags.trackNo ??= parsePair(v)[0];
              break;
          }
          q += 8 + slen + (slen & 1);
        }
      }
    } else if (id === 'id3 ' || id === 'ID3 ') {
      // ID3 chunk is authoritative; parse it first-wins over INFO by resetting below.
      const id3: RawTags = { genres: [] };
      await readId3v2(src, id3, body);
      Object.assign(tags, Object.fromEntries(Object.entries(id3).filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length))));
    }
    p = body + size + (size & 1);
  }
  if (byteRate > 0 && dataSize > 0) {
    tags.duration = dataSize / byteRate;
    tags.bitrate = Math.round((byteRate * 8) / 1000);
  }
}
