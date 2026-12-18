// Hermes lacks a complete TextDecoder, so tag text is decoded by hand.

export function decodeLatin1(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]!);
  return s;
}

export function decodeUtf8(b: Uint8Array): string {
  let s = '';
  let i = 0;
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) i = 3;
  while (i < b.length) {
    const c = b[i++]!;
    let cp: number;
    if (c < 0x80) cp = c;
    else if (c >= 0xc0 && c < 0xe0 && i < b.length) cp = ((c & 0x1f) << 6) | (b[i++]! & 0x3f);
    else if (c >= 0xe0 && c < 0xf0 && i + 1 < b.length) {
      cp = ((c & 0x0f) << 12) | ((b[i]! & 0x3f) << 6) | (b[i + 1]! & 0x3f);
      i += 2;
    } else if (c >= 0xf0 && i + 2 < b.length) {
      cp = ((c & 0x07) << 18) | ((b[i]! & 0x3f) << 12) | ((b[i + 1]! & 0x3f) << 6) | (b[i + 2]! & 0x3f);
      i += 3;
    } else cp = 0xfffd;
    s += String.fromCodePoint(cp);
  }
  return s;
}

export function decodeUtf16(b: Uint8Array, bigEndianDefault = false): string {
  let le = !bigEndianDefault;
  let i = 0;
  if (b[0] === 0xff && b[1] === 0xfe) {
    le = true;
    i = 2;
  } else if (b[0] === 0xfe && b[1] === 0xff) {
    le = false;
    i = 2;
  }
  const units: number[] = [];
  for (; i + 1 < b.length; i += 2) units.push(le ? b[i]! | (b[i + 1]! << 8) : (b[i]! << 8) | b[i + 1]!);
  let s = '';
  for (let k = 0; k < units.length; k += 4096) s += String.fromCharCode(...units.slice(k, k + 4096));
  return s;
}

export function encodeUtf8(s: string): Uint8Array {
  const out: number[] = [];
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
    else
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 63),
        0x80 | ((cp >> 6) & 63),
        0x80 | (cp & 63),
      );
  }
  return Uint8Array.from(out);
}

/** Trims whitespace and trailing NULs; returns undefined for empty strings. */
export function clean(s: string | undefined | null): string | undefined {
  if (s == null) return undefined;
  const t = s.replace(/\u0000+$/g, '').trim();
  return t.length ? t : undefined;
}
