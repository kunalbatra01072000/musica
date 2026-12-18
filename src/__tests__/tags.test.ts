import { memorySource } from '../lib/bytes';
import { readTags } from '../tags';
import { resolveTcon } from '../tags/genres';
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
});

describe('wav', () => {
  it('reads fmt duration and LIST/INFO', async () => {
    const bytes = wav({ seconds: 3, info: { INAM: 'Tone', IART: 'Lab', IGNR: 'Test', ICRD: '2020' } });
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
