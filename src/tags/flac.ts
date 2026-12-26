import { ascii, type ByteSource, u24be, u32be, u32le } from '../lib/bytes';
import { decodeLatin1, decodeUtf8 } from '../lib/text';
import { id3v2Length } from './id3';
import { parseGainDb, type RawTags, parsePair, parseYear, splitGenres } from './types';

/** Applies Vorbis comments (FLAC / Ogg) to tags. */
export function applyVorbisComments(b: Uint8Array, tags: RawTags) {
  let p = 0;
  const vendorLen = u32le(b, p);
  p += 4 + vendorLen;
  if (p + 4 > b.length) return;
  const count = u32le(b, p);
  p += 4;
  const map = new Map<string, string[]>();
  for (let i = 0; i < count && p + 4 <= b.length; i++) {
    const len = u32le(b, p);
    p += 4;
    const s = decodeUtf8(b.subarray(p, p + len));
    p += len;
    const eq = s.indexOf('=');
    if (eq <= 0) continue;
    const key = s.slice(0, eq).toUpperCase();
    const val = s.slice(eq + 1).trim();
    if (!val) continue;
    map.set(key, [...(map.get(key) ?? []), val]);
  }
  const one = (...keys: string[]) => {
    for (const k of keys) if (map.get(k)?.[0]) return map.get(k)![0];
    return undefined;
  };
  tags.title ??= one('TITLE');
  tags.artist ??= map.get('ARTIST')?.join(', ');
  tags.album ??= one('ALBUM');
  tags.albumArtist ??= one('ALBUMARTIST', 'ALBUM ARTIST', 'ALBUM_ARTIST');
  tags.composer ??= one('COMPOSER');
  tags.comment ??= one('COMMENT', 'DESCRIPTION');
  tags.lyrics ??= one('LYRICS', 'UNSYNCEDLYRICS', 'UNSYNCED LYRICS');
  tags.year ??= parseYear(one('DATE', 'YEAR', 'ORIGINALDATE'));
  const [tn, tt] = parsePair(one('TRACKNUMBER'));
  tags.trackNo ??= tn;
  tags.trackTotal ??= tt ?? parsePair(one('TRACKTOTAL', 'TOTALTRACKS'))[0];
  const [dn, dt] = parsePair(one('DISCNUMBER'));
  tags.discNo ??= dn;
  tags.discTotal ??= dt ?? parsePair(one('DISCTOTAL', 'TOTALDISCS'))[0];
  if (!tags.genres.length && map.get('GENRE')) tags.genres = splitGenres(map.get('GENRE')!);
  const tg = parseGainDb(one('REPLAYGAIN_TRACK_GAIN'));
  const ag = parseGainDb(one('REPLAYGAIN_ALBUM_GAIN'));
  if (tags.replayGain === undefined && (tg !== null || ag !== null))
    tags.replayGain = { track: tg ?? undefined, album: ag ?? undefined };
}

function flacPicture(b: Uint8Array) {
  let p = 0;
  const type = u32be(b, p);
  p += 4;
  const mimeLen = u32be(b, p);
  p += 4;
  const mime = decodeLatin1(b.subarray(p, p + mimeLen)) || 'image/jpeg';
  p += mimeLen;
  const descLen = u32be(b, p);
  p += 4 + descLen + 16;
  const dataLen = u32be(b, p);
  p += 4;
  return { type, mime, data: b.slice(p, p + dataLen) };
}

export async function readFlac(src: ByteSource, tags: RawTags): Promise<void> {
  let p = await id3v2Length(src, 0);
  const magic = await src.read(p, 4);
  if (ascii(magic, 0, 4) !== 'fLaC') throw new Error('Not a FLAC file');
  p += 4;
  let bestPic: ReturnType<typeof flacPicture> | undefined;
  for (let guard = 0; guard < 128; guard++) {
    const h = await src.read(p, 4);
    if (h.length < 4) break;
    const last = (h[0]! & 0x80) !== 0;
    const type = h[0]! & 0x7f;
    const len = u24be(h, 1);
    p += 4;
    if (type === 0) {
      const s = await src.read(p, len);
      const sampleRate = (s[10]! << 12) | (s[11]! << 4) | (s[12]! >> 4);
      const channels = ((s[12]! >> 1) & 7) + 1;
      const totalSamples = (s[13]! & 0x0f) * 2 ** 32 + u32be(s, 14);
      tags.sampleRate = sampleRate;
      tags.channels = channels;
      if (sampleRate > 0 && totalSamples > 0) tags.duration = totalSamples / sampleRate;
    } else if (type === 4) {
      applyVorbisComments(await src.read(p, len), tags);
    } else if (type === 6) {
      const pic = flacPicture(await src.read(p, len));
      if (!bestPic || (pic.type === 3 && bestPic.type !== 3)) bestPic = pic;
    }
    p += len;
    if (last) break;
  }
  if (bestPic && bestPic.data.length > 16 && !tags.picture)
    tags.picture = { mime: bestPic.mime, data: bestPic.data };
  if (tags.duration) tags.bitrate = Math.round((src.size * 8) / tags.duration / 1000);
}
