import { encodeUtf8 } from '../../lib/text';

const enc = (s: string) => encodeUtf8(s);
const latin = (s: string) => Uint8Array.from([...s].map((c) => c.charCodeAt(0) & 0xff));
export const cat = (...parts: (Uint8Array | number[])[]) => {
  const arrs = parts.map((p) => (p instanceof Uint8Array ? p : Uint8Array.from(p)));
  const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0));
  let o = 0;
  for (const a of arrs) {
    out.set(a, o);
    o += a.length;
  }
  return out;
};
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const be16 = (n: number) => [(n >>> 8) & 255, n & 255];
const le32 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
const le16 = (n: number) => [n & 255, (n >>> 8) & 255];
const be24 = (n: number) => [(n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const syncsafe = (n: number) => [(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127];

export const JPEG = cat([0xff, 0xd8, 0xff, 0xe0], new Uint8Array(60).fill(7));
export const PNG = cat(
  [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  new Uint8Array(60).fill(9),
);

// ---------- ID3v2 ----------
type Frame = [string, Uint8Array];
export const textFrame = (id: string, value: string, encoding: 0 | 1 | 3 = 3): Frame => {
  if (encoding === 1) {
    const units = [0xff, 0xfe];
    for (const c of value) {
      const u = c.charCodeAt(0);
      units.push(u & 255, u >> 8);
    }
    return [id, cat([1], units)];
  }
  return [id, cat([encoding], encoding === 3 ? enc(value) : latin(value))];
};
export const usltFrame = (text: string): Frame => ['USLT', cat([3], latin('eng'), [0], enc(text))];
export const apicFrame = (data: Uint8Array, mime = 'image/jpeg', type = 3): Frame => [
  'APIC',
  cat([0], latin(mime), [0, type], latin('cover'), [0], data),
];

export function id3v2(frames: Frame[], version: 3 | 4 = 3): Uint8Array {
  const body = cat(
    ...frames.map(([id, data]) =>
      cat(latin(id), version === 4 ? syncsafe(data.length) : be32(data.length), [0, 0], data),
    ),
  );
  return cat(latin('ID3'), [version, 0, 0], syncsafe(body.length), body);
}

export function id3v1(title: string, artist: string, genre: number): Uint8Array {
  const field = (s: string, n: number) =>
    cat(latin(s.slice(0, n)), new Uint8Array(n - Math.min(n, s.length)));
  return cat(
    latin('TAG'),
    field(title, 30),
    field(artist, 30),
    field('', 30),
    field('1999', 4),
    field('', 28),
    [0, 5],
    [genre],
  );
}

/** MPEG1 Layer III 128kbps 44.1kHz stereo frames (417 bytes each). */
export function mp3Frames(count: number, xingFrames?: number): Uint8Array {
  const frames: Uint8Array[] = [];
  for (let i = 0; i < count; i++) {
    const f = new Uint8Array(417);
    f.set([0xff, 0xfb, 0x90, 0x00]);
    if (i === 0 && xingFrames !== undefined) {
      f.set(latin('Xing'), 4 + 32);
      f.set(be32(1), 4 + 32 + 4);
      f.set(be32(xingFrames), 4 + 32 + 8);
    }
    frames.push(f);
  }
  return cat(...frames);
}

// ---------- FLAC ----------
export function flac(opts: {
  sampleRate: number;
  totalSamples: number;
  comments: string[];
  picture?: Uint8Array;
}) {
  const si = new Uint8Array(34);
  si.set(be16(4096), 0);
  si.set(be16(4096), 2);
  const sr = opts.sampleRate;
  const ch = 2 - 1;
  const bps = 16 - 1;
  si[10] = (sr >> 12) & 255;
  si[11] = (sr >> 4) & 255;
  si[12] = ((sr & 15) << 4) | (ch << 1) | (bps >> 4);
  si[13] = ((bps & 15) << 4) | Math.floor(opts.totalSamples / 2 ** 32);
  si.set(be32(opts.totalSamples >>> 0), 14);
  const vendor = enc('test');
  const vc = cat(
    le32(vendor.length),
    vendor,
    le32(opts.comments.length),
    ...opts.comments.map((c) => cat(le32(enc(c).length), enc(c))),
  );
  const blocks: Uint8Array[] = [cat([0], be24(34), si), cat([4], be24(vc.length), vc)];
  if (opts.picture) {
    const mime = latin('image/png');
    const pic = cat(
      be32(3),
      be32(mime.length),
      mime,
      be32(0),
      be32(1),
      be32(1),
      be32(24),
      be32(0),
      be32(opts.picture.length),
      opts.picture,
    );
    blocks.push(cat([6], be24(pic.length), pic));
  }
  const last = blocks[blocks.length - 1]!;
  last[0] = last[0]! | 0x80;
  return cat(latin('fLaC'), ...blocks, new Uint8Array(100));
}

// ---------- MP4 ----------
const atom = (type: string, ...children: (Uint8Array | number[])[]) => {
  const body = cat(...children);
  return cat(be32(body.length + 8), latin(type), body);
};
const dataAtom = (kind: number, value: Uint8Array | number[]) =>
  atom('data', be32(kind), be32(0), value);
const strItem = (type: string, v: string) => atom(type, dataAtom(1, enc(v)));

export function mp4(opts: {
  title: string;
  artist: string;
  album: string;
  genreIdx?: number;
  genre?: string;
  track: [number, number];
  disc: [number, number];
  year: string;
  lyrics?: string;
  cover?: Uint8Array;
  timescale: number;
  duration: number;
  moovFirst?: boolean;
  /** Adds an audio track whose sample table is padded to this many bytes. */
  trak?: { channels: number; sampleRate: number; tableBytes: number };
}) {
  const mvhd = atom(
    'mvhd',
    [0, 0, 0, 0],
    be32(0),
    be32(0),
    be32(opts.timescale),
    be32(opts.duration),
    new Uint8Array(80),
  );
  const items = [
    strItem('\u00a9nam', opts.title),
    strItem('\u00a9ART', opts.artist),
    strItem('\u00a9alb', opts.album),
    strItem('\u00a9day', opts.year),
    atom('trkn', dataAtom(0, [0, 0, ...be16(opts.track[0]), ...be16(opts.track[1]), 0, 0])),
    atom('disk', dataAtom(0, [0, 0, ...be16(opts.disc[0]), ...be16(opts.disc[1])])),
  ];
  if (opts.genreIdx !== undefined) items.push(atom('gnre', dataAtom(0, be16(opts.genreIdx + 1))));
  if (opts.genre) items.push(strItem('\u00a9gen', opts.genre));
  if (opts.lyrics) items.push(strItem('\u00a9lyr', opts.lyrics));
  if (opts.cover) items.push(atom('covr', dataAtom(13, opts.cover)));
  const meta = atom('meta', [0, 0, 0, 0], atom('hdlr', new Uint8Array(25)), atom('ilst', ...items));
  const traks: Uint8Array[] = [];
  if (opts.trak) {
    const entry = atom(
      'mp4a',
      new Uint8Array(6),
      be16(1),
      new Uint8Array(8),
      be16(opts.trak.channels),
      be16(16),
      be16(0),
      be16(0),
      be16(opts.trak.sampleRate),
      be16(0),
    );
    const stsd = atom('stsd', [0, 0, 0, 0], be32(1), entry);
    const stbl = atom('stbl', stsd, atom('stsz', new Uint8Array(opts.trak.tableBytes)));
    traks.push(atom('trak', atom('tkhd', new Uint8Array(84)), atom('mdia', atom('minf', stbl))));
  }
  const moov = atom('moov', mvhd, ...traks, atom('udta', meta));
  const ftyp = atom('ftyp', latin('M4A '), be32(0), latin('M4A isom'));
  const mdat = atom('mdat', new Uint8Array(2000));
  return opts.moovFirst ? cat(ftyp, moov, mdat) : cat(ftyp, mdat, moov);
}

// ---------- WAV ----------
export function wav(opts: { seconds: number; info: Record<string, string>; id3?: Uint8Array }) {
  const sampleRate = 8000;
  const byteRate = sampleRate * 2;
  const fmt = cat(
    latin('fmt '),
    le32(16),
    le16(1),
    le16(1),
    le32(sampleRate),
    le32(byteRate),
    le16(2),
    le16(16),
  );
  const dataLen = byteRate * opts.seconds;
  const data = cat(latin('data'), le32(dataLen), new Uint8Array(dataLen));
  const infoBody = cat(
    latin('INFO'),
    ...Object.entries(opts.info).map(([k, v]) => {
      const b = cat(enc(v), [0]);
      return cat(latin(k), le32(b.length), b, b.length & 1 ? [0] : []);
    }),
  );
  const list = cat(latin('LIST'), le32(infoBody.length), infoBody);
  const id3 = opts.id3
    ? cat(latin('id3 '), le32(opts.id3.length), opts.id3, opts.id3.length & 1 ? [0] : [])
    : new Uint8Array(0);
  const body = cat(latin('WAVE'), fmt, data, list, id3);
  return cat(latin('RIFF'), le32(body.length), body);
}
