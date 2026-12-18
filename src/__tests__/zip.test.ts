import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';

import { crc32, extractEntry, readCentralDirectory } from '../backup/zip';
import { concat, memorySource } from '../lib/bytes';
import { encodeUtf8 } from '../lib/text';

/** Builds a zip the same way the exporter does (streaming entries with data descriptors). */
function makeZip(files: { name: string; data: Uint8Array; deflate?: boolean }[]): Uint8Array {
  const parts: Uint8Array[] = [];
  const zip = new Zip((err, chunk) => {
    if (err) throw err;
    parts.push(chunk);
  });
  for (const f of files) {
    const e = f.deflate ? new ZipDeflate(f.name, { level: 6 }) : new ZipPassThrough(f.name);
    zip.add(e);
    // Push in small chunks to mimic FileHandle streaming.
    for (let i = 0; i < f.data.length; i += 7) e.push(f.data.subarray(i, i + 7), i + 7 >= f.data.length);
    if (!f.data.length) e.push(new Uint8Array(0), true);
  }
  zip.end();
  return concat(parts);
}

async function extractAll(bytes: Uint8Array) {
  const src = memorySource(bytes);
  const out: Record<string, Uint8Array> = {};
  for (const e of await readCentralDirectory(src)) {
    const chunks: Uint8Array[] = [];
    await extractEntry(src, e, (c) => chunks.push(c.slice()), 16);
    out[e.name] = concat(chunks);
  }
  return out;
}

describe('zip reader', () => {
  it('computes standard CRC-32', () => {
    expect(crc32(encodeUtf8('123456789')).toString(16)).toBe('cbf43926');
  });

  it('round-trips stored and deflated entries, including data that looks like zip headers', async () => {
    // Contains a data-descriptor signature (PK\x07\x08) that confuses streaming unzip.
    const tricky = Uint8Array.from({ length: 132 }, (_, i) => (i === 40 ? 0x50 : i === 41 ? 0x4b : i === 42 ? 7 : i === 43 ? 8 : i));
    const files = [
      { name: 'manifest.json', data: encodeUtf8('{"app":"musica"}'), deflate: true },
      { name: 'musica.db', data: new Uint8Array(5000).fill(3), deflate: true },
      { name: 'music/a.mp3', data: tricky },
      { name: 'artwork/empty.jpg', data: new Uint8Array(0) },
    ];
    const out = await extractAll(makeZip(files));
    for (const f of files) expect(Array.from(out[f.name]!)).toEqual(Array.from(f.data));
  });

  it('rejects truncated archives', async () => {
    const z = makeZip([{ name: 'musica.db', data: new Uint8Array(300).fill(1) }]);
    await expect(readCentralDirectory(memorySource(z.subarray(0, z.length - 30)))).rejects.toThrow();
  });

  it('detects corrupted entry data', async () => {
    const z = makeZip([{ name: 'music/x.mp3', data: new Uint8Array(200).fill(9) }]);
    const bad = z.slice();
    bad[80] = bad[80]! ^ 0xff;
    await expect(extractAll(bad)).rejects.toThrow(/corrupt/);
  });
});
