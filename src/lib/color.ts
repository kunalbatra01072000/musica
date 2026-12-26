import type { RGBAImage } from './png';

export interface Palette {
  base: string;
  accent: string;
}

export const hex = (r: number, g: number, b: number) =>
  `#${[r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`;

export function parseHex(h: string): [number, number, number] {
  const s = h.replace('#', '');
  const full = s.length === 3 ? [...s].map((c) => c + c).join('') : s;
  const n = parseInt(full.slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s, l];
}

export function hslToHex(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] =
    h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return hex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

/** Relative luminance (WCAG). */
export function luminance(h: string): number {
  const [r, g, b] = parseHex(h).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** WCAG contrast ratio between two hex colours (1–21). */
export function contrast(a: string, b: string): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/**
 * Extracts a base (dominant, quantized-bucket) and accent (most vibrant) color.
 * Buckets pixels in a 4-bit-per-channel histogram, weighting saturated colors for the accent.
 */
export function extractPalette(img: RGBAImage): Palette {
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  let best: { score: number; r: number; g: number; b: number } | undefined;
  const px = img.pixels;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3]! < 128) continue;
    const r = px[i]!;
    const g = px[i + 1]!;
    const b = px[i + 2]!;
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const e = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    e.n++;
    e.r += r;
    e.g += g;
    e.b += b;
    buckets.set(key, e);
    const [, s, l] = rgbToHsl(r, g, b);
    const score = s * (1 - Math.abs(l - 0.5) * 1.6);
    if (!best || score > best.score) best = { score, r, g, b };
  }
  if (!buckets.size) return { base: '#3A3A44', accent: '#8E8EF5' };
  let top = { n: 0, r: 0, g: 0, b: 0 };
  for (const e of buckets.values()) if (e.n > top.n) top = e;
  const base = hex(top.r / top.n, top.g / top.n, top.b / top.n);
  let accent = best && best.score > 0.15 ? hex(best.r, best.g, best.b) : base;
  // Keep the accent usable on both themes: clamp lightness and boost saturation slightly.
  const [h, s, l] = rgbToHsl(...parseHex(accent));
  accent = hslToHex(h, Math.min(1, s * 1.1), Math.min(0.65, Math.max(0.45, l)));
  return { base, accent };
}

/** Darkens a color for gradient backgrounds, guaranteeing ≥ 4.5:1 contrast with white text. */
export function backdrop(base: string, dark: boolean): string {
  const [h, s, l0] = rgbToHsl(...parseHex(base));
  let l = dark ? Math.min(l0, 0.3) : Math.max(0.35, Math.min(l0, 0.5));
  const sat = Math.min(s, dark ? 0.6 : 0.55);
  let out = hslToHex(h, sat, l);
  while (luminance(out) > (dark ? 0.12 : 0.18) && l > 0.05) {
    l -= 0.02;
    out = hslToHex(h, sat, l);
  }
  return out;
}

export const contrastWithWhite = (c: string) => 1.05 / (luminance(c) + 0.05);
