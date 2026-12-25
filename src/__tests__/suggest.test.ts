import {
  countRules,
  insertTrack,
  setTrackGenres,
  upsertAlbum,
  upsertArtist,
} from '../db/repos/library';
import type { Db } from '../db/types';
import { decadePresets, rankSuggestions, valueSuggestions } from '../playlists/suggest';
import { testDb } from './fixtures/db';

async function addSong(
  db: Db,
  title: string,
  artist: string,
  album: string,
  year: number,
  genres: string[],
  plays = 0,
) {
  const artistId = await upsertArtist(db, artist);
  const al = await upsertAlbum(db, { title: album, albumArtist: artist, addedAt: 1, year });
  const id = await insertTrack(db, {
    filePath: `music/${title}.mp3`,
    fileHash: title,
    originalName: `${title}.mp3`,
    format: 'mp3',
    size: 1,
    duration: 200,
    title,
    artistId,
    albumId: al.id,
    year,
    addedAt: 1,
    originalTags: {
      title,
      artist,
      album,
      albumArtist: artist,
      genres,
      trackNo: null,
      discNo: null,
      year,
      composer: null,
    },
  });
  await setTrackGenres(db, id, genres);
  await db.run('UPDATE tracks SET play_count = ? WHERE id = ?', [plays, id]);
  return id;
}

describe('smart playlist value suggestions', () => {
  it('ranks exact, then prefix, then word, then anywhere, most played first', () => {
    const rows = ['Deep House', 'House', 'Housewife Pop', 'Tech-house'].map((value, i) => ({
      value,
      songs: 1,
      plays: i,
    }));
    expect(rankSuggestions(rows, 'house').map((r) => r.value)).toEqual([
      'House',
      'Housewife Pop',
      'Tech-house',
      'Deep House',
    ]);
    expect(rankSuggestions(rows, '').map((r) => r.value)[0]).toBe('Tech-house');
    expect(rankSuggestions(rows, 'jazz')).toEqual([]);
  });

  it('suggests library values that make the same rule as typing them', async () => {
    const db = await testDb();
    await addSong(db, 'Halo', 'Beyoncé', 'I Am… Sasha Fierce', 2008, ['R&B', 'Pop'], 9);
    await addSong(db, 'Formation', 'Beyoncé', 'Lemonade', 2016, ['R&B'], 2);
    await addSong(db, 'Bekhayali', 'Sachet Tandon', 'Kabir Singh', 2019, ['Bollywood'], 30);

    // Accents and case aside, like search.
    const artists = await valueSuggestions(db, 'artist', 'beyonce');
    expect(artists).toEqual([{ value: 'Beyoncé', songs: 2, plays: 11 }]);
    expect((await valueSuggestions(db, 'genre', '')).map((g) => g.value)).toEqual([
      'Bollywood',
      'R&B',
      'Pop',
    ]);
    expect((await valueSuggestions(db, 'album', 'sasha')).map((a) => a.value)).toEqual([
      'I Am… Sasha Fierce',
    ]);

    const picked = artists[0]!.value;
    const count = (value: string) =>
      countRules(db, { root: { match: 'all', rules: [{ field: 'artist', op: 'is', value }] } });
    expect(await count(picked)).toBe(2);
    expect(await count('Beyoncé')).toBe(2);

    expect(await decadePresets(db)).toEqual([
      { label: '2010s', value: 2010, op: 'between', value2: 2019 },
      { label: '2000s', value: 2000, op: 'between', value2: 2009 },
    ]);
    expect(
      await countRules(db, {
        root: {
          match: 'all',
          rules: [{ field: 'year', op: 'between', value: 2010, value2: 2019 }],
        },
      }),
    ).toBe(2);
  });
});
