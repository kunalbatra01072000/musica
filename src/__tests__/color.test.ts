import { zlibSync } from 'fflate';

import { backdrop, contrastWithWhite, extractPalette, rgbToHsl, parseHex } from '../lib/color';
import { decodePng } from '../lib/png';

const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const chunk = (type: string, data: Uint8Array) =>
  Uint8Array.from([...be32(data.length), ...[...type].map((c) => c.charCodeAt(0)), ...data, 0, 0, 0, 0]);

/** Encodes an RGB PNG using the given per-row filter to exercise the decoder's unfiltering. */
function encodePng(w: number, h: number, rgb: (x: number, y: number) => [number, number, number], filter = 0) {
  const raw: number[] = [];
  const rows: number[][] = [];
  for (let y = 0; y < h; y++) {
    const row: number[] = [];
    for (let x = 0; x < w; x++) row.push(...rgb(x, y));
    rows.push(row);
  }
  for (let y = 0; y < h; y++) {
    const row = rows[y]!;
    raw.push(filter);
    for (let i = 0; i < row.length; i++) {
      const a = i >= 3 ? row[i - 3]! : 0;
      const up = y > 0 ? rows[y - 1]![i]! : 0;
      raw.push(filter === 1 ? (row[i]! - a) & 255 : filter === 2 ? (row[i]! - up) & 255 : row[i]!);
    }
  }
  const ihdr = Uint8Array.from([...be32(w), ...be32(h), 8, 2, 0, 0, 0]);
  return Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...chunk('IHDR', ihdr),
    ...chunk('IDAT', zlibSync(Uint8Array.from(raw))),
    ...chunk('IEND', new Uint8Array(0)),
  ]);
}

describe('decodePng', () => {
  it.each([0, 1, 2])('decodes RGB with filter %s', (filter) => {
    const png = encodePng(3, 2, (x, y) => [x * 50, y * 100, 7], filter);
    const img = decodePng(png);
    expect(img.width).toBe(3);
    expect(Array.from(img.pixels.subarray(0, 4))).toEqual([0, 0, 7, 255]);
    expect(Array.from(img.pixels.subarray(20, 24))).toEqual([100, 100, 7, 255]);
  });
});

describe('extractPalette', () => {
  it('finds the dominant base and a vibrant accent', () => {
    // Mostly dark navy with a small vivid orange patch.
    const png = encodePng(8, 8, (x, y) => (x < 2 && y < 2 ? [255, 120, 0] : [20, 24, 60]));
    const p = extractPalette(decodePng(png));
    expect(p.base).toBe('#14183c');
    const [h, s] = rgbToHsl(...parseHex(p.accent));
    expect(h).toBeGreaterThan(20);
    expect(h).toBeLessThan(40);
    expect(s).toBeGreaterThan(0.8);
  });

  it('falls back to base for grayscale art', () => {
    const p = extractPalette(decodePng(encodePng(4, 4, () => [128, 128, 128])));
    expect(rgbToHsl(...parseHex(p.accent))[1]).toBe(0);
  });

  it('builds backdrops readable under white text', () => {
    for (const c of ['#ffee88', '#00ffcc', '#ffffff', '#101010', '#3355ff']) {
      expect(contrastWithWhite(backdrop(c, true))).toBeGreaterThanOrEqual(4.5);
      expect(contrastWithWhite(backdrop(c, false))).toBeGreaterThanOrEqual(4.5);
    }
  });
});
