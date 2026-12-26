import { type ByteSource, memorySource } from '../lib/bytes';
import { readTags } from '../tags';
import { resolveTcon } from '../tags/genres';
import { audioProblem } from '../tags/validate';
import {
  apicFrame,
  cat,
  flac,
  id3v1,
  id3v2,
  JPEG,
  mp3Frames,
  mp4,
  PNG,
  textFrame,
  usltFrame,
  wav,
} from './fixtures/audio';

describe('resolveTcon', () => {
  it.each([
    ['(17)', ['Rock']],
    ['17', ['Rock']],
    ['(17)Classic', ['Classic']],
    ['Synthwave', ['Synthwave']],
    ['(RX)', ['Remix']],
    ['(13)(17)', ['Pop', 'Rock']],
  ])('%s', (input, expected) => expect(resolveTcon(input)).toEqual(expected));
});

/** A memory source that records the largest single read. */
function trackedSource(bytes: Uint8Array): ByteSource & { maxRead: number } {
  const inner = memorySource(bytes);
  const src = {
    size: inner.size,
    maxRead: 0,
    read: (offset: number, length: number) => {
      src.maxRead = Math.max(src.maxRead, length);
      return inner.read(offset, length);
    },
  };
  return src;
}

describe('mp3', () => {
  it('reads ID3v2.3 text, genre, track, lyrics, artwork and Xing duration', async () => {
    const tag = id3v2([
      textFrame('TIT2', 'Café del Mar', 1),
      textFrame('TPE1', 'Energy 52'),
      textFrame('TALB', 'Trance Classics', 0),
      textFrame('TPE2', 'Various Artists'),
      textFrame('TCON', '(31)'),
      textFrame('TRCK', '3/12'),
      textFrame('TPOS', '1/2'),
      textFrame('TYER', '1993'),
      usltFrame('line one\nline two'),
      apicFrame(JPEG, 'image/jpeg', 0),
      apicFrame(PNG, 'image/png', 3),
    ]);
    const { format, tags } = await readTags(memorySource(cat(tag, mp3Frames(20, 1000))), 'mp3');
    expect(format).toBe('mp3');
    expect(tags).toMatchObject({
      title: 'Café del Mar',
      artist: 'Energy 52',
      album: 'Trance Classics',
      albumArtist: 'Various Artists',
      genres: ['Trance'],
      trackNo: 3,
      trackTotal: 12,
      discNo: 1,
      discTotal: 2,
      year: 1993,
      lyrics: 'line one\nline two',
      sampleRate: 44100,
    });
    // Front cover (type 3) wins over "other" (type 0).
    expect(tags.picture?.mime).toBe('image/png');
    expect(tags.duration).toBeCloseTo((1000 * 1152) / 44100, 3);
  });

  it('reads ReplayGain from TXXX frames (for volume levelling)', async () => {
    const tag = id3v2([
      textFrame('TXXX', 'replaygain_track_gain\u0000-6.48 dB'),
      textFrame('TXXX', 'REPLAYGAIN_ALBUM_GAIN\u0000+1.20 dB', 0),
      textFrame('TXXX', 'SOMETHING ELSE\u0000-3 dB'),
    ]);
    const { tags } = await readTags(memorySource(cat(tag, mp3Frames(4))), 'mp3');
    expect(tags.replayGain).toEqual({ track: -6.48, album: 1.2 });
  });

  it('reads ID3v2.4 multi-value genres', async () => {
    const tag = id3v2([textFrame('TCON', 'Rock\u0000Pop'), textFrame('TDRC', '2004-05-01')], 4);
    const { tags } = await readTags(memorySource(cat(tag, mp3Frames(4))), 'mp3');
    expect(tags.genres).toEqual(['Rock', 'Pop']);
    expect(tags.year).toBe(2004);
  });

  it('estimates CBR duration and falls back to ID3v1', async () => {
    const bytes = cat(mp3Frames(100), id3v1('Old Song', 'Old Band', 17));
    const { tags } = await readTags(memorySource(bytes), 'mp3');
    expect(tags.title).toBe('Old Song');
    expect(tags.artist).toBe('Old Band');
    expect(tags.genres).toEqual(['Rock']);
    expect(tags.trackNo).toBe(5);
    expect(tags.bitrate).toBe(128);
    expect(tags.duration).toBeCloseTo((100 * 417 * 8) / 128000, 2);
  });

  it('returns empty tags for garbage without throwing', async () => {
    const { tags } = await readTags(memorySource(new Uint8Array(500).fill(3)), 'mp3');
    expect(tags.title).toBeUndefined();
    expect(tags.genres).toEqual([]);
  });
});

describe('id3 with huge artwork', () => {
  const huge = cat([0xff, 0xd8, 0xff, 0xe0], new Uint8Array(9 * 1024 * 1024));
  it.each([3, 4] as const)(
    'v2.%s: skips the oversized picture without reading it and keeps the rest',
    async (version) => {
      const tag = id3v2(
        [
          textFrame('TIT2', 'Big'),
          apicFrame(huge, 'image/jpeg', 3),
          apicFrame(PNG, 'image/png', 0),
        ],
        version,
      );
      const src = trackedSource(cat(tag, mp3Frames(4)));
      const { tags } = await readTags(src, 'mp3');
      expect(tags.title).toBe('Big');
      expect(tags.picture?.mime).toBe('image/png');
      expect(tags.picture?.data.length).toBe(PNG.length);
      expect(src.maxRead).toBeLessThan(1024 * 1024);
    },
  );

  it('still reads tags bigger than the old 32 MiB limit', async () => {
    const pad = cat([0xff, 0xd8, 0xff, 0xe0], new Uint8Array(33 * 1024 * 1024));
    const tag = id3v2([apicFrame(pad), textFrame('TIT2', 'After art')]);
    const { tags } = await readTags(memorySource(cat(tag, mp3Frames(4))), 'mp3');
    expect(tags.title).toBe('After art');
    expect(tags.picture).toBeUndefined();
  });

  it('copies the chosen picture out of the tag buffer', async () => {
    const tag = id3v2([apicFrame(JPEG)]);
    const { tags } = await readTags(memorySource(cat(tag, mp3Frames(4))), 'mp3');
    expect(tags.picture?.data.byteLength).toBe(tags.picture?.data.buffer.byteLength);
  });
});

describe('flac', () => {
  it('reads streaminfo, vorbis comments and picture', async () => {
    const bytes = flac({
      sampleRate: 44100,
      totalSamples: 44100 * 200,
      comments: [
        'TITLE=Blue',
        'ARTIST=Joni',
        'ALBUM=Blue',
        'ALBUMARTIST=Joni Mitchell',
        'GENRE=Folk',
        'GENRE=Rock',
        'TRACKNUMBER=4',
        'TRACKTOTAL=10',
        'DATE=1971-06-22',
        'UNSYNCEDLYRICS=Songs are like tattoos',
        'REPLAYGAIN_TRACK_GAIN=-7.10 dB',
        'REPLAYGAIN_ALBUM_GAIN=-6.50 dB',
      ],
      picture: PNG,
    });
    const { format, tags } = await readTags(memorySource(bytes));
    expect(format).toBe('flac');
    expect(tags).toMatchObject({
      title: 'Blue',
      albumArtist: 'Joni Mitchell',
      genres: ['Folk', 'Rock'],
      trackNo: 4,
      trackTotal: 10,
      year: 1971,
      lyrics: 'Songs are like tattoos',
      sampleRate: 44100,
      channels: 2,
      replayGain: { track: -7.1, album: -6.5 },
    });
    expect(tags.duration).toBeCloseTo(200, 5);
    expect(tags.picture?.mime).toBe('image/png');
  });
});

describe('mp4', () => {
  it.each([true, false])('reads ilst atoms (moov first: %s)', async (moovFirst) => {
    const bytes = mp4({
      title: 'Halo',
      artist: 'Beyoncé',
      album: 'I Am',
      genreIdx: 13,
      track: [2, 14],
      disc: [1, 1],
      year: '2008-11-12T08:00:00Z',
      lyrics: '[00:01.00]Remember',
      cover: JPEG,
      timescale: 1000,
      duration: 261000,
      moovFirst,
    });
    const { format, tags } = await readTags(memorySource(bytes), 'm4a');
    expect(format).toBe('m4a');
    expect(tags).toMatchObject({
      title: 'Halo',
      artist: 'Beyoncé',
      album: 'I Am',
      genres: ['Pop'],
      trackNo: 2,
      trackTotal: 14,
      discNo: 1,
      year: 2008,
      lyrics: '[00:01.00]Remember',
    });
    expect(tags.duration).toBe(261);
    expect(tags.picture?.mime).toBe('image/jpeg');
  });

  it('reads stream info and tags without loading the sample tables', async () => {
    const bytes = mp4({
      title: 'Audiobook',
      artist: 'Narrator',
      album: 'Book',
      track: [1, 1],
      disc: [1, 1],
      year: '2020',
      cover: PNG,
      timescale: 1000,
      duration: 36_000_000,
      moovFirst: true,
      trak: { channels: 2, sampleRate: 44100, tableBytes: 4 * 1024 * 1024 },
    });
    const src = trackedSource(bytes);
    const { tags } = await readTags(src, 'm4a');
    expect(tags).toMatchObject({
      title: 'Audiobook',
      channels: 2,
      sampleRate: 44100,
      duration: 36000,
    });
    expect(tags.picture?.mime).toBe('image/png');
    expect(src.maxRead).toBeLessThan(64 * 1024);
  });
});

describe('wav', () => {
  it('reads fmt duration and LIST/INFO', async () => {
    const bytes = wav({
      seconds: 3,
      info: { INAM: 'Tone', IART: 'Lab', IGNR: 'Test', ICRD: '2020' },
    });
    const { format, tags } = await readTags(memorySource(bytes), 'wav');
    expect(format).toBe('wav');
    expect(tags).toMatchObject({ title: 'Tone', artist: 'Lab', genres: ['Test'], year: 2020 });
    expect(tags.duration).toBe(3);
  });

  it('prefers an embedded id3 chunk', async () => {
    const bytes = wav({
      seconds: 1,
      info: { INAM: 'Info Title' },
      id3: id3v2([textFrame('TIT2', 'ID3 Title'), apicFrame(JPEG)]),
    });
    const { tags } = await readTags(memorySource(bytes), 'wav');
    expect(tags.title).toBe('ID3 Title');
    expect(tags.picture).toBeDefined();
  });
});

describe('audio check', () => {
  const enc = (t: string) => new TextEncoder().encode(t);
  const problem = (b: Uint8Array, hint?: Parameters<typeof audioProblem>[1]) =>
    audioProblem(memorySource(b), hint);
  const mp4Song = (moovFirst: boolean) =>
    mp4({
      title: 'T',
      artist: 'A',
      album: 'B',
      track: [1, 1],
      disc: [1, 1],
      year: '2008',
      timescale: 1000,
      duration: 1000,
      moovFirst,
    });

  it('accepts audio in each container, also with broken or no tags', async () => {
    expect(await problem(mp3Frames(5), 'mp3')).toBeNull();
    expect(await problem(cat(id3v2([textFrame('TIT2', 'x')]), mp3Frames(5)), 'mp3')).toBeNull();
    // A damaged ID3 frame inside a valid tag, and a lone frame with an ID3v1 tag.
    expect(
      await problem(cat(id3v2([['TIT2', new Uint8Array([9, 9])]]), mp3Frames(3)), 'mp3'),
    ).toBeNull();
    expect(await problem(cat(mp3Frames(1), id3v1('t', 'a', 1)), 'mp3')).toBeNull();
    expect(await problem(wav({ seconds: 1, info: {} }), 'wav')).toBeNull();
    expect(
      await problem(flac({ sampleRate: 44100, totalSamples: 100, comments: [] }), 'flac'),
    ).toBeNull();
    expect(await problem(mp4Song(true), 'm4a')).toBeNull();
    expect(await problem(mp4Song(false), 'm4a')).toBeNull();
  });

  it('rejects files that only look like audio by name', async () => {
    expect(await problem(enc('not a wave file'), 'wav')).toBe('Not a WAVE file');
    expect(await problem(enc('hello world, this is text'), 'mp3')).toBe(
      'No audio found in the file',
    );
    expect(await problem(new Uint8Array(0), 'mp3')).toBe('Empty or too small to be audio');
    // Tags but no audio after them.
    expect(await problem(cat(id3v2([textFrame('TIT2', 'x')]), new Uint8Array(400)), 'mp3')).toBe(
      'No audio found in the file',
    );
    expect(await problem(cat(enc('RIFF'), [4, 0, 0, 0], enc('WAVE')), 'wav')).toMatch(
      /Damaged WAVE/,
    );
    // A RIFF header and format chunk but no data chunk.
    const noData = wav({ seconds: 0, info: {} });
    const i = new TextDecoder('latin1').decode(noData).indexOf('data');
    expect(await problem(noData.slice(0, i), 'wav')).toBe('Damaged WAVE file (no audio data)');
    expect(await problem(cat(enc('fLaC'), [4, 0, 0, 8], new Uint8Array(8)), 'flac')).toMatch(
      /Damaged FLAC/,
    );
    expect(await problem(enc('just some bytes here'), 'm4a')).toBe('Not an MP4/M4A file');
  });
});
