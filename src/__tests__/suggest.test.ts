import {
  countRules,
  insertTrack,
  setTrackGenres,
  upsertAlbum,
  upsertArtist,
} from '../db/repos/library';
import type { Db } from '../db/types';
import { setSongMood } from '../db/repos/mood';
import { addRemix, getRemixByTrack, rulesMood, smartRemixSongs } from '../db/repos/remix';
import type { RemixPlan } from '../remix/plan';
import { createPlaylist, getPlaylist, parseRules } from '../db/repos/playlists';
import { compileRules, describeRules, type SmartRules } from '../playlists/rules';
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

describe('rules with several values', () => {
  // "Rock songs by Demi or Katy that are Energy or Dance" (the user's example).
  const example: SmartRules = {
    root: {
      match: 'all',
      rules: [
        { field: 'genre', op: 'is', value: 'Rock' },
        { field: 'artist', op: 'isAnyOf', values: ['Demi Lovato', 'katy perry'] },
        { field: 'mood', op: 'isAnyOf', values: ['energy', 'dance'] },
      ],
    },
  };

  async function lib() {
    const db = await testDb();
    const ids = {
      demiRock: await addSong(db, 'Confident', 'Demi Lovato', 'Confident', 2015, ['Rock']),
      katyRock: await addSong(db, 'Part Of Me', 'Katy Perry', 'Teenage Dream', 2012, ['Rock']),
      katyChill: await addSong(db, 'Bigger', 'Katy Perry', 'Witness', 2017, ['Rock']),
      katyPop: await addSong(db, 'Roar', 'Katy Perry', 'Prism', 2013, ['Pop']),
      other: await addSong(db, 'Halo', 'Beyonc?', 'Sasha', 2008, ['Rock']),
    };
    await setSongMood(db, [ids.demiRock, ids.other, ids.katyPop], 'energy');
    await setSongMood(db, [ids.katyRock], 'dance');
    await setSongMood(db, [ids.katyChill], 'chill');
    return { db, ids };
  }

  it('matches each value like a single "is" rule (case, credits, picked moods)', async () => {
    const { db, ids } = await lib();
    const c = compileRules(example);
    expect(c.params).toEqual(['Rock', 'Demi Lovato', 'katy perry']);
    const rows = await db.all<{ id: number }>(
      `SELECT t.id FROM tracks t WHERE ${c.where} ORDER BY t.id`,
      c.params,
    );
    expect(rows.map((r) => r.id)).toEqual([ids.demiRock, ids.katyRock]);
    // One value is exactly the single-value rule.
    const one = compileRules({
      root: { match: 'all', rules: [{ field: 'artist', op: 'isAnyOf', values: ['Katy Perry'] }] },
    });
    const is = compileRules({
      root: { match: 'all', rules: [{ field: 'artist', op: 'is', value: 'Katy Perry' }] },
    });
    expect(one.where).toBe(is.where);
    // "is none of" is the opposite.
    const none = await countRules(db, {
      root: {
        match: 'all',
        rules: [{ field: 'artist', op: 'isNoneOf', values: ['Demi Lovato', 'Katy Perry'] }],
      },
    });
    expect(none).toBe(1);
    expect(() =>
      compileRules({
        root: { match: 'all', rules: [{ field: 'mood', op: 'isAnyOf', values: [] }] },
      }),
    ).toThrow();
  });

  it('saves and loads nested groups and old playlists unchanged', async () => {
    const { db } = await lib();
    const nested: SmartRules = {
      root: {
        match: 'all',
        rules: [
          { field: 'genre', op: 'is', value: 'Rock' },
          {
            match: 'any',
            rules: [
              { field: 'artist', op: 'is', value: 'Demi Lovato' },
              { field: 'year', op: 'lt', value: 2013 },
            ],
          },
        ],
      },
      sort: { field: 'random', dir: 'asc' },
    };
    for (const rules of [nested, example]) {
      const id = await createPlaylist(db, 'x', 'smart', rules);
      expect(parseRules((await getPlaylist(db, id))!.rules)).toEqual(rules);
    }
    // Rock and (Demi or before 2013): Confident, Part Of Me, Halo.
    expect(await countRules(db, nested)).toBe(3);
    const old = parseRules(
      '{"root":{"match":"all","rules":[{"field":"genre","op":"contains","value":"rock"}]}}',
    )!;
    expect(await countRules(db, old)).toBe(4);
  });
});

describe('smart remixes', () => {
  it('picks matching songs, never remixes or short songs, best mood fit or most played first', async () => {
    const db = await testDb();
    const rock: number[] = [];
    for (let i = 0; i < 30; i++)
      rock.push(await addSong(db, `Rock ${i}`, 'Band', 'LP', 2010, ['Rock'], i));
    const short = await addSong(db, 'Interlude', 'Band', 'LP', 2010, ['Rock'], 99);
    await db.run('UPDATE tracks SET duration = 30 WHERE id = ?', [short]);
    // An earlier remix tagged Rock is a library song too, but never a source.
    await addRemix(db, {
      trackId: rock[29]!,
      kind: 'mix',
      artistId: null,
      albumId: null,
      sources: [rock[0]!, rock[1]!],
      keepOrder: false,
      plan: {} as RemixPlan,
      seed: 1,
      createdAt: 1,
    });
    const rules: SmartRules = {
      root: { match: 'all', rules: [{ field: 'genre', op: 'is', value: 'rock' }] },
    };
    const { tracks, matched } = await smartRemixSongs(db, rules);
    expect(matched).toBe(29);
    expect(tracks).toHaveLength(25);
    // Most played first: Rock 28 (28 plays) down to Rock 4.
    expect(tracks[0]!.title).toBe('Rock 28');
    expect(tracks.at(-1)!.title).toBe('Rock 4');
    expect((await smartRemixSongs(db, { ...rules, limit: 3 })).tracks).toHaveLength(3);

    // With a mood rule, the songs picked for that mood come first.
    await setSongMood(db, [rock[2]!, rock[3]!], 'energy');
    const energy: SmartRules = {
      root: {
        match: 'all',
        rules: [
          { field: 'genre', op: 'is', value: 'Rock' },
          { field: 'mood', op: 'isAnyOf', values: ['energy', 'dance'] },
        ],
      },
    };
    expect(rulesMood(energy.root)).toBe('energy');
    const mood = await smartRemixSongs(db, energy);
    expect(
      mood.tracks
        .slice(0, 2)
        .map((t) => t.title)
        .sort(),
    ).toEqual(['Rock 2', 'Rock 3']);
  });

  it('keeps the rules with the remix and describes them', async () => {
    const db = await testDb();
    const id = await addSong(db, 'Mix', 'musica', 'musica Remixes', 2026, []);
    const rules: SmartRules = {
      root: {
        match: 'all',
        rules: [
          { field: 'genre', op: 'is', value: 'Rock' },
          { field: 'artist', op: 'isAnyOf', values: ['Demi Lovato', 'Katy Perry'] },
          { field: 'mood', op: 'isAnyOf', values: ['energy', 'dance'] },
          {
            match: 'any',
            rules: [
              { field: 'year', op: 'lt', value: 2013 },
              { field: 'favorite', op: 'isTrue' },
            ],
          },
        ],
      },
    };
    await addRemix(db, {
      trackId: id,
      kind: 'mix',
      artistId: null,
      albumId: null,
      sources: [],
      keepOrder: false,
      plan: {} as RemixPlan,
      seed: 1,
      createdAt: 1,
      rules,
      rulesName: 'Rock Demi Katy',
    });
    const r = (await getRemixByTrack(db, id))!;
    expect(r.rules).toEqual(rules);
    expect(r.rulesName).toBe('Rock Demi Katy');
    expect(describeRules(rules.root)).toBe(
      'Genre is Rock · Artist is any of Demi Lovato, Katy Perry · Mood is any of Energy, Dance · (Year < 2013 or Favorite: yes)',
    );
  });
});
