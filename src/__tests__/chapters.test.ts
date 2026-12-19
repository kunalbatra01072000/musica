import { memorySource } from '../lib/bytes';
import { encodeUtf8 } from '../lib/text';
import { chapterAt, readChapters } from '../tags/chapters';
import { readTags } from '../tags';
import { cat, id3v2, mp3Frames, textFrame } from './fixtures/audio';

const latin = (s: string) => Uint8Array.from([...s].map((c) => c.charCodeAt(0)));
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const be16 = (n: number) => [(n >>> 8) & 255, n & 255];
const be64 = (n: number) => [...be32(Math.floor(n / 2 ** 32)), ...be32(n >>> 0)];
const atom = (type: string, ...children: (Uint8Array | number[])[]) => {
  const body = cat(...children);
  return cat(be32(body.length + 8), latin(type), body);
};

/** ID3v2.3 CHAP frame with an embedded TIT2 sub-frame. */
function chap(id: string, startMs: number, endMs: number, title: string): [string, Uint8Array] {
  const [, tit2] = textFrame('TIT2', title);
  const sub = cat(latin('TIT2'), be32(tit2.length), [0, 0], tit2);
  return ['CHAP', cat(latin(id), [0], be32(startMs), be32(endMs), be32(0xffffffff), be32(0xffffffff), sub)];
}

describe('chapters', () => {
  it('reads ID3 CHAP frames in time order and keeps normal tags working', async () => {
    const file = cat(
      id3v2([
        textFrame('TIT2', 'Book'),
        chap('ch1', 61_500, 120_000, 'Two'),
        chap('ch0', 0, 61_500, 'One'),
      ]),
      mp3Frames(5),
    );
    const chapters = await readChapters(memorySource(file), 'mp3');
    expect(chapters).toEqual([
      { start: 0, title: 'One' },
      { start: 61.5, title: 'Two' },
    ]);
    const { tags } = await readTags(memorySource(file), 'mp3');
    expect(tags.title).toBe('Book');
  });

  it('reads a QuickTime chapter text track referenced by tref/chap', async () => {
    const samples = ['Intro', 'Middle', 'Ending'].map((t) => cat(be16(encodeUtf8(t).length), encodeUtf8(t)));
    const ftyp = atom('ftyp', latin('M4B '), be32(0));
    // mdat payload holds the chapter text samples back to back.
    const payload = cat(...samples);
    const mdatHeader = 8;
    const sampleBase = ftyp.length + mdatHeader;
    const mdat = atom('mdat', payload);

    const tkhd = (id: number) => atom('tkhd', [0, 0, 0, 0], be32(0), be32(0), be32(id), new Uint8Array(68));
    const audioTrak = atom('trak', tkhd(1), atom('tref', atom('chap', be32(2))));
    const mdhd = atom('mdhd', [0, 0, 0, 0], be32(0), be32(0), be32(1000), be32(300_000), [0, 0, 0, 0]);
    const stbl = atom(
      'stbl',
      atom('stts', [0, 0, 0, 0], be32(2), be32(1), be32(90_000), be32(2), be32(105_000)),
      atom('stsz', [0, 0, 0, 0], be32(0), be32(3), ...samples.map((s) => be32(s.length))),
      atom('stsc', [0, 0, 0, 0], be32(1), be32(1), be32(3), be32(1)),
      atom('stco', [0, 0, 0, 0], be32(1), be32(sampleBase)),
    );
    const textTrak = atom('trak', tkhd(2), atom('mdia', mdhd, atom('minf', stbl)));
    const mvhd = atom('mvhd', [0, 0, 0, 0], be32(0), be32(0), be32(1000), be32(300_000), new Uint8Array(80));
    const file = cat(ftyp, mdat, atom('moov', mvhd, audioTrak, textTrak));

    const chapters = await readChapters(memorySource(file), 'm4a');
    expect(chapters).toEqual([
      { start: 0, title: 'Intro' },
      { start: 90, title: 'Middle' },
      { start: 195, title: 'Ending' },
    ]);
  });

  it('falls back to Nero chpl chapters', async () => {
    const entry = (sec: number, title: string) => cat(be64(sec * 1e7), [encodeUtf8(title).length], encodeUtf8(title));
    const chpl = atom('chpl', [1, 0, 0, 0], be32(0), [2], entry(0, 'Start'), entry(42, 'Later'));
    const mvhd = atom('mvhd', [0, 0, 0, 0], be32(0), be32(0), be32(1000), be32(60_000), new Uint8Array(80));
    const file = cat(atom('ftyp', latin('M4A '), be32(0)), atom('moov', mvhd, atom('udta', chpl)));
    expect(await readChapters(memorySource(file), 'm4a')).toEqual([
      { start: 0, title: 'Start' },
      { start: 42, title: 'Later' },
    ]);
  });

  it('finds the current chapter', () => {
    const ch = [
      { start: 0, title: 'a' },
      { start: 10, title: 'b' },
      { start: 20, title: 'c' },
    ];
    expect(chapterAt(ch, 0)).toBe(0);
    expect(chapterAt(ch, 9.9)).toBe(1); // within the 0.25 s lead-in
    expect(chapterAt(ch, 25)).toBe(2);
  });
});
