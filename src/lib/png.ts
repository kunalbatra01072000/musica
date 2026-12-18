import { unzlibSync } from 'fflate';

import { ascii, u32be } from './bytes';

export interface RGBAImage {
  width: number;
  height: number;
  /** RGBA, 8 bits per channel */
  pixels: Uint8Array;
}

/** Minimal PNG decoder for small 8-bit RGB/RGBA/gray images (used on tiny artwork thumbnails). */
export function decodePng(b: Uint8Array): RGBAImage {
  if (b[0] !== 0x89 || ascii(b, 1, 3) !== 'PNG') throw new Error('Not a PNG');
  let p = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let palette: Uint8Array | undefined;
  const idat: Uint8Array[] = [];
  while (p + 8 <= b.length) {
    const len = u32be(b, p);
    const type = ascii(b, p + 4, 4);
    const data = b.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      width = u32be(data, 0);
      height = u32be(data, 4);
      bitDepth = data[8]!;
      colorType = data[9]!;
      if (data[12] !== 0) throw new Error('Interlaced PNG not supported');
    } else if (type === 'PLTE') palette = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  if (bitDepth !== 8) throw new Error(`Unsupported bit depth ${bitDepth}`);
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`Unsupported color type ${colorType}`);

  const total = idat.reduce((n, d) => n + d.length, 0);
  const joined = new Uint8Array(total);
  let o = 0;
  for (const d of idat) {
    joined.set(d, o);
    o += d.length;
  }
  const raw = unzlibSync(joined);
  const stride = width * channels;
  const out = new Uint8Array(width * height * channels);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = out.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : undefined;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? cur[x - channels]! : 0;
      const up = prev ? prev[x]! : 0;
      const c = prev && x >= channels ? prev[x - channels]! : 0;
      let v = line[x]!;
      switch (filter) {
        case 1:
          v += a;
          break;
        case 2:
          v += up;
          break;
        case 3:
          v += (a + up) >> 1;
          break;
        case 4: {
          const pp = a + up - c;
          const pa = Math.abs(pp - a);
          const pb = Math.abs(pp - up);
          const pc = Math.abs(pp - c);
          v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c;
          break;
        }
      }
      cur[x] = v & 0xff;
    }
  }
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const s = i * channels;
    let r: number, g: number, bl: number, al = 255;
    if (colorType === 0) r = g = bl = out[s]!;
    else if (colorType === 4) {
      r = g = bl = out[s]!;
      al = out[s + 1]!;
    } else if (colorType === 3) {
      const idx = out[s]! * 3;
      r = palette?.[idx] ?? 0;
      g = palette?.[idx + 1] ?? 0;
      bl = palette?.[idx + 2] ?? 0;
    } else {
      r = out[s]!;
      g = out[s + 1]!;
      bl = out[s + 2]!;
      if (colorType === 6) al = out[s + 3]!;
    }
    pixels.set([r, g, bl, al], i * 4);
  }
  return { width, height, pixels };
}
