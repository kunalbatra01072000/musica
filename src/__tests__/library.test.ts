import {
  addGenreToTracks,
  albumTracks,
  artistTracks,
  cleanupOrphans,
  deleteTracks,
  fillArtistsFromAlbum,
  getAlbum,
  getArtist,
  getTrack,
  insertTrack,
  listAlbums,
  listArtists,
  listGenres,
  listTracks,
  moveTracksToAlbum,
  onSongsEdited,
  type SongsEdited,
  setPinned,
  queryRules,
  recordPlay,
  releaseAsSingles,
  reorderAlbumTracks,
  resetAlbum,
  resetTracks,
  search,
  setArtistArtwork,
  setFavorite,
  setRating,
  setTrackArtwork,
  singlesMissingArtwork,
  splitSharedSingles,
  splitUnknownAlbums,
  onRemixesReplaced,
  trackGenres,
  UNKNOWN_ALBUM,
  undoAlbumMove,
  updateAlbum,
  updateTracks,
  upsertAlbum,
  upsertArtist,
  countRules,
} from '../db/repos/library';
import { addRemix, listRemixTracks, replacedRemixTracks } from '../db/repos/remix';
import { featuredInTitle, splitArtists, trackArtists } from '../db/repos/artists';
import { getLyrics, matchLyricsFile, setLyrics } from '../db/repos/lyrics';
import { refreshRemixLyrics } from '../remix/lyrics';
import {
  addToPlaylist,
  createPlaylist,
  getPlaylist,
  listPlaylists,
  manualEntries,
  playlistTracks,
  reorderEntries,
  updatePlaylist,
} from '../db/repos/playlists';
import { getSetting, setSetting } from '../db/repos/settings';
import { migrate, REPAIRS_VERSION, SCHEMA_VERSION } from '../db/migrations';
import { placeImported } from '../import/destination';
import { importOne, type ImportEnv, metaFromFilename, resolveMetadata } from '../import/pipeline';
import { skipReason } from '../import/queue';
import { moveAlbumSong } from '../lib/albumOrder';
import { rankAlbums } from '../lib/albumTargets';
import { memorySource } from '../lib/bytes';
import { collectionFromKey, collectionTracks, listCollections } from '../playlists/collections';
import { apicFrame, cat, id3v2, JPEG, mp3Frames, textFrame, usltFrame } from './fixtures/audio';
import { testDb } from './fixtures/db';

type Files = Map<string, Uint8Array>;

function fakeEnv(
  db: ImportEnv['db'],
  files: Files,
  now = 1_700_000_000_000,
): ImportEnv & { art: string[]; discarded: string[] } {
  let n = 0;
  const art: string[] = [];
  const discarded: string[] = [];
  return {
    db,
    art,
    discarded,
    stage: async (item) => {
      const data = files.get(item.uri);
      if (!data) throw new Error('missing');
      const uri = `staging/${n++}`;
      files.set(uri, data);
      return { uri, size: data.length };
    },
    hash: async (uri) => {
      const d = files.get(uri)!;
      let h = 0;
      for (const b of d) h = (h * 31 + b) >>> 0;
      return `${h}-${d.length}`;
    },
    open: async (uri) => ({ ...memorySource(files.get(uri)!), close: () => {} }),
    commit: async (uri, ext) => {
      const p = `music/${n++}.${ext}`;
      files.set(p, files.get(uri)!);
      files.delete(uri);
      return p;
    },
    discard: (uri) => {
      discarded.push(uri);
      files.delete(uri);
    },
    saveArtwork: async () => {
      const p = `artwork/${art.length}.jpg`;
      art.push(p);
      return { path: p, palette: { base: '#112233', accent: '#ff0000' } };
    },
    now: () => now,
  };
}

const song = (
  title: string,
  artist: string,
  album: string,
  opts: {
    genre?: string;
    year?: string;
    track?: string;
    art?: boolean;
    lyrics?: string;
    salt?: number;
  } = {},
) =>
  cat(
    id3v2([
      textFrame('TIT2', title),
      textFrame('TPE1', artist),
      textFrame('TALB', album),
      ...(opts.genre ? [textFrame('TCON', opts.genre)] : []),
      ...(opts.year ? [textFrame('TYER', opts.year)] : []),
      ...(opts.track ? [textFrame('TRCK', opts.track)] : []),
      ...(opts.lyrics ? [usltFrame(opts.lyrics)] : []),
      ...(opts.art ? [apicFrame(JPEG)] : []),
    ]),
    mp3Frames(10, 1000 + (opts.salt ?? 0)),
  );

async function seed() {
  const db = await testDb();
  const files: Files = new Map([
    [
      'a.mp3',
      song('Alpha', 'Band A', 'First', {
        genre: 'Rock',
        year: '1994',
        track: '1',
        art: true,
        lyrics: '[00:01.00]Hi',
      }),
    ],
    [
      'b.mp3',
      song('Beta', 'Band A', 'First', {
        genre: 'Rock',
        year: '1994',
        track: '2',
        art: true,
        salt: 1,
      }),
    ],
    ['c.mp3', song('Gamma', 'Band B', 'Second', { genre: 'Jazz', year: '2003', salt: 2 })],
    ['d.mp3', song('Delta', 'Band B', 'Second', { genre: 'Jazz;Rock', year: '2005', salt: 3 })],
    [
      'dup.mp3',
      song('Alpha', 'Band A', 'First', {
        genre: 'Rock',
        year: '1994',
        track: '1',
        art: true,
        lyrics: '[00:01.00]Hi',
      }),
    ],
    ['notes.txt', new Uint8Array(10)],
    ['05 - Mystery Artist - Lost Song.mp3', mp3Frames(5)],
  ]);
  const env = fakeEnv(db, files);
  const outcomes = [];
  for (const name of [
    'a.mp3',
    'b.mp3',
    'c.mp3',
    'd.mp3',
    'dup.mp3',
    'notes.txt',
    '05 - Mystery Artist - Lost Song.mp3',
  ])
    outcomes.push(await importOne(env, { uri: name, name }));
  return { db, env, outcomes };
}

/** The seed's two albums, "First" and "Second" (the untagged song is a single between them). */
async function albumsOf(db: ImportEnv['db']) {
  return (await listAlbums(db)).filter((a) => a.releaseType === 'album');
}

describe('migrations', () => {
  it('migrates to the latest version idempotently', async () => {
    const db = await testDb();
    expect(await migrate(db)).toBe(SCHEMA_VERSION);
  });
});

describe('import pipeline', () => {
  it('imports, dedupes, skips unsupported files and parses filenames', async () => {
    const { db, env, outcomes } = await seed();
    expect(outcomes.map((o) => o.status)).toEqual([
      'added',
      'added',
      'added',
      'added',
      'duplicate',
      'unsupported',
      'added',
    ]);
    expect(env.discarded).toEqual(['staging/8']);
    // Artwork saved once per album.
    expect(env.art).toHaveLength(1);

    const albums = await listAlbums(db);
    expect(albums.map((a) => [a.title, a.trackCount])).toEqual([
      ['First', 2],
      ['Lost Song', 1],
      ['Second', 2],
    ]);
    // A song without an album is its own single, named after it.
    expect(albums.map((a) => a.releaseType)).toEqual(['album', 'single', 'album']);
    expect(albums[0]!.artwork).toBe('artwork/0.jpg');

    const lost = (await search(db, 'lost')).tracks[0]!;
    expect(lost).toMatchObject({ title: 'Lost Song', artist: 'Mystery Artist', trackNo: 5 });

    const genres = await listGenres(db);
    expect(genres.map((g) => [g.name, g.trackCount])).toEqual([
      ['Jazz', 2],
      ['Rock', 3],
    ]);
    const first = outcomes[0]!;
    if (first.status !== 'added') throw new Error();
    expect((await getLyrics(db, first.trackId))?.synced).toBe(1);
  });

  it('cleans up the committed file when the DB insert fails', async () => {
    const db = await testDb();
    const files: Files = new Map([['x.mp3', song('X', 'Y', 'Z')]]);
    const env = fakeEnv(db, files);
    await db.exec('DROP TABLE track_genres');
    const out = await importOne(env, { uri: 'x.mp3', name: 'x.mp3' });
    expect(out.status).toBe('failed');
    expect(env.discarded[0]).toMatch(/^music\//);
    expect(await listAlbums(db)).toEqual([]);
  });

  it.each([
    ['01 - Artist - Title.mp3', { trackNo: 1, artist: 'Artist', title: 'Title' }],
    ['02. Just A Title.flac', { trackNo: 2, title: 'Just A Title' }],
    ['Artist – Title – Remix.m4a', { artist: 'Artist', title: 'Title - Remix' }],
    ['plain.wav', { title: 'plain' }],
  ])('metaFromFilename(%s)', (name, expected) => expect(metaFromFilename(name)).toEqual(expected));
});

describe('library edits', () => {
  it('edits tracks and resets to original tags', async () => {
    const { db, outcomes } = await seed();
    const id = (outcomes[2] as { trackId: number }).trackId;
    await updateTracks(db, [id], {
      title: 'Gamma (Live)',
      artist: 'Band C',
      album: 'Live',
      genres: ['Live', 'Jazz'],
    });
    let t = await getTrack(db, id);
    expect(t).toMatchObject({
      title: 'Gamma (Live)',
      artist: 'Band C',
      album: 'Live',
      albumArtist: 'Band C',
    });
    expect((await trackGenres(db, id)).map((g) => g.name)).toEqual(['Jazz', 'Live']);
    expect((await search(db, 'live')).tracks.map((x) => x.id)).toEqual([id]);

    await resetTracks(db, [id]);
    t = await getTrack(db, id);
    expect(t).toMatchObject({ title: 'Gamma', artist: 'Band B', album: 'Second' });
    expect((await trackGenres(db, id)).map((g) => g.name)).toEqual(['Jazz']);
    // Orphans removed.
    expect((await listArtists(db)).map((a) => a.name)).not.toContain('Band C');
    expect((await listGenres(db)).map((g) => g.name)).not.toContain('Live');
  });

  it('gives songs without an artist their album artist (not "Various Artists")', async () => {
    expect(resolveMetadata({ title: 'A', albumArtist: 'Band A', genres: [] }, 'a.mp3').artist).toBe(
      'Band A',
    );
    expect(
      resolveMetadata({ title: 'A', albumArtist: 'Various Artists', genres: [] }, 'X - a.mp3')
        .artist,
    ).toBe('X');
    expect(
      resolveMetadata({ title: 'A', artist: 'Me', albumArtist: 'Band A', genres: [] }, 'a.mp3')
        .artist,
    ).toBe('Me');

    const { db, outcomes } = await seed();
    const id = (outcomes[2] as { trackId: number }).trackId;
    // An older import: the song says "Unknown Artist", its album says Band B.
    await updateTracks(db, [id], { artist: 'Unknown Artist' });
    expect((await getTrack(db, id))!.artist).toBe('Unknown Artist');
    expect(await fillArtistsFromAlbum(db)).toBe(1);
    expect((await getTrack(db, id))!).toMatchObject({ artist: 'Band B', albumArtist: 'Band B' });
    expect((await trackArtists(db, id)).map((a) => a.name)).toEqual(['Band B']);
    expect((await search(db, 'band b')).tracks.map((t) => t.id)).toContain(id);

    // Album artist set later on the album: its unknown songs follow.
    const album = (await getTrack(db, id))!.albumId!;
    await updateTracks(db, [id], { artist: 'Unknown Artist' });
    await updateAlbum(db, album, { albumArtist: 'Various Artists' });
    expect((await getTrack(db, id))!.artist).toBe('Unknown Artist');
    await updateAlbum(db, album, { albumArtist: 'Band Z' });
    expect((await getTrack(db, id))!.artist).toBe('Band Z');
  });

  it('renames an album, merges on collision and resets', async () => {
    const { db } = await seed();
    const [first, second] = await albumsOf(db);
    await updateAlbum(db, second!.id, { title: 'Second (Deluxe)', year: 2010 });
    expect((await getAlbum(db, second!.id))!.title).toBe('Second (Deluxe)');
    expect((await albumTracks(db, second!.id)).every((t) => t.year === 2010)).toBe(true);
    expect((await search(db, 'deluxe')).tracks).toHaveLength(2);

    // Rename "First" so it collides with "Second (Deluxe)" by Band B → merge.
    const merged = await updateAlbum(db, first!.id, {
      title: 'Second (Deluxe)',
      albumArtist: 'Band B',
    });
    expect(merged).toBe(second!.id);
    expect(await albumTracks(db, merged)).toHaveLength(4);
    expect((await getAlbum(db, merged))!.artwork).toBe('artwork/0.jpg');

    await resetAlbum(db, merged);
    expect((await getAlbum(db, merged))!.title).toBe('Second');
  });

  it('lets a song override its album artwork until reset', async () => {
    const { db } = await seed();
    const [album] = await listAlbums(db);
    const [a, b] = await albumTracks(db, album!.id);
    await setTrackArtwork(db, [a!.id], 'artwork/song.jpg', { bg: '#111', fg: '#eee' } as never);
    expect(await getTrack(db, a!.id)).toMatchObject({
      artwork: 'artwork/song.jpg',
      ownArtwork: 'artwork/song.jpg',
    });
    expect(JSON.parse((await getTrack(db, a!.id))!.palette!)).toEqual({ bg: '#111', fg: '#eee' });
    expect(await getTrack(db, b!.id)).toMatchObject({ artwork: album!.artwork, ownArtwork: null });

    await resetTracks(db, [a!.id]);
    expect(await getTrack(db, a!.id)).toMatchObject({ ownArtwork: null, artwork: album!.artwork });
  });

  it('moves songs into another album and undoes it, restoring emptied albums', async () => {
    const { db } = await seed();
    const [first, second] = await albumsOf(db);
    const firstTracks = await albumTracks(db, first!.id);
    const ids = firstTracks.map((t) => t.id);

    const { albumId, previous } = await moveTracksToAlbum(db, ids, { albumId: second!.id });
    expect(albumId).toBe(second!.id);
    expect(await albumTracks(db, second!.id)).toHaveLength(4);
    expect(await getAlbum(db, first!.id)).toBeNull();
    expect((await search(db, 'alpha second')).tracks.map((t) => t.title)).toEqual(['Alpha']);

    await undoAlbumMove(db, previous);
    const restored = await getAlbum(db, first!.id);
    expect(restored).toMatchObject({
      title: 'First',
      albumArtist: 'Band A',
      artwork: 'artwork/0.jpg',
      trackCount: 2,
    });
    expect((await albumTracks(db, second!.id)).map((t) => t.title).sort()).toEqual([
      'Delta',
      'Gamma',
    ]);
  });

  it('moves songs into a new album named by the user', async () => {
    const { db } = await seed();
    const lost = (await listTracks(db)).find((t) => t.title === 'Lost Song')!;
    const { albumId } = await moveTracksToAlbum(db, [lost.id], { newTitle: ' Found ' });
    expect(await getAlbum(db, albumId)).toMatchObject({
      title: 'Found',
      albumArtist: 'Mystery Artist',
    });
    expect((await listAlbums(db)).map((a) => a.title)).not.toContain('Unknown Album');
  });

  it('reorders album songs and resets the order', async () => {
    const { db } = await seed();
    const [, second] = await albumsOf(db);
    const [delta, gamma] = await albumTracks(db, second!.id);
    expect([delta!.title, gamma!.title]).toEqual(['Delta', 'Gamma']);
    await reorderAlbumTracks(db, [
      { id: gamma!.id, discNo: null },
      { id: delta!.id, discNo: null },
    ]);
    expect((await albumTracks(db, second!.id)).map((t) => [t.title, t.trackNo])).toEqual([
      ['Gamma', 1],
      ['Delta', 2],
    ]);
    await resetAlbum(db, second!.id);
    expect((await albumTracks(db, second!.id)).map((t) => t.trackNo)).toEqual([null, null]);
  });

  it('moves a song into the disc it is dropped in', () => {
    const songs = [
      { id: 1, discNo: 1 },
      { id: 2, discNo: 1 },
      { id: 3, discNo: 2 },
      { id: 4, discNo: 2 },
    ];
    const ids = (l: { id: number; discNo: number | null }[]) => l.map((s) => `${s.id}:${s.discNo}`);
    expect(ids(moveAlbumSong(songs, 2, 1))).toEqual(['1:1', '3:1', '2:1', '4:2']);
    expect(ids(moveAlbumSong(songs, 0, 3))).toEqual(['2:1', '3:2', '4:2', '1:2']);
    expect(ids(moveAlbumSong(songs, 3, 2))).toEqual(['1:1', '2:1', '4:2', '3:2']);
    // On the boundary a song keeps its disc.
    expect(ids(moveAlbumSong(songs, 0, 1))).toEqual(['2:1', '1:1', '3:2', '4:2']);
  });

  it('gives artists and playlists their own image', async () => {
    const { db } = await seed();
    const band = (await listArtists(db)).find((a) => a.name === 'Band A')!;
    expect(band).toMatchObject({ artwork: 'artwork/0.jpg', ownArtwork: null });
    await setArtistArtwork(db, band.id, 'artwork/band.jpg', null);
    expect(await getArtist(db, band.id)).toMatchObject({
      artwork: 'artwork/band.jpg',
      ownArtwork: 'artwork/band.jpg',
    });
    await setArtistArtwork(db, band.id, null, null);
    expect((await getArtist(db, band.id))!.artwork).toBe('artwork/0.jpg');

    const pid = await createPlaylist(db, 'Mix', 'manual');
    await updatePlaylist(db, pid, { artwork: 'artwork/mix.jpg' });
    expect((await listPlaylists(db)).find((p) => p.id === pid)!.covers).toEqual([
      'artwork/mix.jpg',
    ]);
  });

  it('bulk-assigns genres, favorites, plays and deletes', async () => {
    const { db, outcomes } = await seed();
    const ids = outcomes
      .filter((o) => o.status === 'added')
      .map((o) => (o as { trackId: number }).trackId);
    await addGenreToTracks(db, ids.slice(0, 2), 'Classics');
    expect((await listGenres(db)).find((g) => g.name === 'Classics')?.trackCount).toBe(2);
    await setFavorite(db, [ids[0]!], true);
    await recordPlay(db, ids[1]!, true, 5);
    await recordPlay(db, ids[1]!, false, 9);
    const t = await getTrack(db, ids[1]!);
    expect(t).toMatchObject({ playCount: 2, lastPlayedAt: 9 });
    const paths = await deleteTracks(db, [ids[4]!]);
    expect(paths).toHaveLength(1);
    expect((await listAlbums(db)).map((a) => a.title)).not.toContain('Unknown Album');
    expect(await cleanupOrphans(db)).toEqual([]);
  });

  it('rates songs (clamped 0–5) and smart rules use the rating', async () => {
    const { db, outcomes } = await seed();
    const ids = outcomes
      .filter((o) => o.status === 'added')
      .map((o) => (o as { trackId: number }).trackId);
    await setRating(db, ids.slice(0, 2), 5);
    await setRating(db, [ids[2]!], 9);
    await setRating(db, [ids[3]!], 3);
    expect((await getTrack(db, ids[2]!))!.rating).toBe(5);
    const top = await queryRules(db, {
      root: { match: 'all', rules: [{ field: 'rating', op: 'gte', value: 4 }] },
    });
    expect(top.map((t) => t.id).sort()).toEqual(ids.slice(0, 3).sort());
    await setRating(db, [ids[0]!], 0);
    expect((await getTrack(db, ids[0]!))!.rating).toBe(0);
  });
});

describe('search', () => {
  it('matches prefixes across fields, ignoring diacritics', async () => {
    const { db } = await seed();
    expect((await search(db, 'gam')).tracks.map((t) => t.title)).toEqual(['Gamma']);
    expect((await search(db, 'band b jazz')).tracks.map((t) => t.title).sort()).toEqual([
      'Delta',
      'Gamma',
    ]);
    expect((await search(db, 'band')).artists).toHaveLength(2);
    expect((await search(db, 'sec')).albums.map((a) => a.title)).toEqual(['Second']);
    expect(await search(db, '  ')).toEqual({ tracks: [], albums: [], artists: [], genres: [] });
    expect((await search(db, '"')).tracks).toEqual([]);
  });
});

describe('smart rules', () => {
  it('evaluates nested any/all groups with sort and limit', async () => {
    const { db } = await seed();
    const rows = await queryRules(db, {
      root: {
        match: 'all',
        rules: [
          { field: 'genre', op: 'is', value: 'rock' },
          {
            match: 'any',
            rules: [
              { field: 'year', op: 'lt', value: 2000 },
              { field: 'title', op: 'startsWith', value: 'Del' },
            ],
          },
        ],
      },
      sort: { field: 'year', dir: 'desc' },
      limit: 2,
    });
    // Alpha and Beta share 1994; ties break by id in the sort direction.
    expect(rows.map((r) => r.title)).toEqual(['Delta', 'Beta']);
  });

  it('supports date and bool rules', async () => {
    const { db, outcomes } = await seed();
    const id = (outcomes[1] as { trackId: number }).trackId;
    await recordPlay(db, id, true, Date.now());
    const recent = await queryRules(db, {
      root: { match: 'all', rules: [{ field: 'lastPlayedAt', op: 'inLast', value: 7 }] },
    });
    expect(recent.map((r) => r.id)).toEqual([id]);
    const never = await queryRules(db, {
      root: { match: 'all', rules: [{ field: 'lastPlayedAt', op: 'never' }] },
    });
    expect(never).toHaveLength(4);
    const favs = await queryRules(db, {
      root: { match: 'all', rules: [{ field: 'favorite', op: 'isTrue' }] },
    });
    expect(favs).toEqual([]);
  });

  it('rejects invalid rules', async () => {
    const { db } = await seed();
    await expect(
      queryRules(db, {
        root: { match: 'all', rules: [{ field: 'year', op: 'contains', value: 'x' }] },
      }),
    ).rejects.toThrow();
  });
});

describe('collections', () => {
  it('lists non-empty special albums with stable daily shuffles', async () => {
    const { db, outcomes } = await seed();
    await setFavorite(db, [(outcomes[0] as { trackId: number }).trackId], true);
    const cols = await listCollections(db);
    const keys = cols.map((c) => c.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        'recently-added',
        'favorites',
        'never-played',
        'decade-1990',
        'decade-2000',
        'genre-Rock',
      ]),
    );
    expect(keys).not.toContain('most-played');
    expect(cols.find((c) => c.key === 'decade-1990')!.count).toBe(2);
    const mix = collectionFromKey('genre-Rock')!;
    const a = await collectionTracks(db, mix, 1e12);
    const b = await collectionTracks(db, mix, 1e12 + 1000);
    expect(a.map((t) => t.id)).toEqual(b.map((t) => t.id));
  });

  it('summarizes each collection like its own track list (count and covers)', async () => {
    const { db, outcomes } = await seed();
    await setFavorite(db, [(outcomes[0] as { trackId: number }).trackId], true);
    const now = 1e12;
    const cols = await listCollections(db, now);
    expect(cols.length).toBeGreaterThan(3);
    for (const c of cols) {
      const preview = await collectionTracks(db, { ...c, rules: { ...c.rules, limit: 24 } }, now);
      const covers = [...new Set(preview.map((t) => t.artwork).filter((x): x is string => !!x))];
      expect({ key: c.key, count: c.count, covers: c.covers }).toEqual({
        key: c.key,
        count: await countRules(db, c.rules, now),
        covers: covers.slice(0, 4),
      });
    }
  });

  it('limits album lists in SQL, keeping the order', async () => {
    const { db } = await seed();
    const all = await listAlbums(db, 'addedAt');
    expect((await listAlbums(db, 'addedAt', 2)).map((a) => a.id)).toEqual(all.slice(0, 2).map((a) => a.id));
  });
});

describe('playlists', () => {
  it('manages manual and smart playlists', async () => {
    const { db, outcomes } = await seed();
    const ids = outcomes
      .filter((o) => o.status === 'added')
      .map((o) => (o as { trackId: number }).trackId);
    const pid = await createPlaylist(db, 'Road Trip', 'manual');
    await addToPlaylist(db, pid, [ids[2]!, ids[0]!, ids[0]!]);
    let entries = await manualEntries(db, pid);
    expect(entries.map((e) => e.title)).toEqual(['Gamma', 'Alpha', 'Alpha']);
    await reorderEntries(db, pid, [entries[1]!.entryId, entries[2]!.entryId, entries[0]!.entryId]);
    entries = await manualEntries(db, pid);
    expect(entries.map((e) => e.title)).toEqual(['Alpha', 'Alpha', 'Gamma']);

    const sid = await createPlaylist(db, 'Jazz', 'smart', {
      root: { match: 'all', rules: [{ field: 'genre', op: 'is', value: 'Jazz' }] },
    });
    expect(
      (await playlistTracks(db, (await getPlaylist(db, sid))!)).map((t) => t.title).sort(),
    ).toEqual(['Delta', 'Gamma']);
    const list = await listPlaylists(db);
    expect(list.map((p) => [p.name, p.trackCount])).toEqual(
      expect.arrayContaining([
        ['Road Trip', 3],
        ['Jazz', 2],
      ]),
    );
  });
});

describe('lyrics + settings', () => {
  it('matches .lrc files and prefers synced lyrics', async () => {
    const { db, outcomes } = await seed();
    const c = (outcomes[2] as { trackId: number }).trackId;
    expect(await matchLyricsFile(db, 'c.lrc')).toBe(c);
    expect(await matchLyricsFile(db, 'Band B - Delta.lrc')).toBe(
      (outcomes[3] as { trackId: number }).trackId,
    );
    expect(await matchLyricsFile(db, 'nothing.lrc')).toBeNull();
    await setLyrics(db, c, 'embedded', 'plain words');
    await setLyrics(db, c, 'lrc', '[00:02.00]timed');
    expect((await getLyrics(db, c))?.source).toBe('lrc');
  });

  it('stores JSON settings', async () => {
    const db = await testDb();
    expect(await getSetting(db, 'theme', 'system')).toBe('system');
    await setSetting(db, 'theme', 'dark');
    await setSetting(db, 'theme', 'light');
    expect(await getSetting(db, 'theme', 'system')).toBe('light');
  });
});

describe('album suggestions', () => {
  it('ranks same-artist and name-matching albums first and skips the current album', () => {
    const albums = [
      { id: 1, title: 'Abbey Road', albumArtist: 'The Beatles' },
      { id: 2, title: 'Blue Train', albumArtist: 'John Coltrane' },
      { id: 3, title: 'Unknown Album', albumArtist: 'Unknown Artist' },
      { id: 4, title: 'Zebra Tales', albumArtist: 'Someone' },
    ];
    const track = {
      albumId: 3,
      title: 'Moment’s Notice',
      artist: 'John Coltrane',
      album: 'Unknown Album',
      albumArtist: 'Unknown Artist',
      originalName: '02 Blue Train - Moments Notice.flac',
    };
    expect(rankAlbums(albums, [track]).map((a) => a.id)).toEqual([2, 1, 4]);
    // Songs from different albums: nothing is skipped.
    expect(rankAlbums(albums, [track, { ...track, albumId: 4 }])).toHaveLength(4);
  });
});

describe('import destinations', () => {
  it('places imported songs into an album, an artist or a playlist', async () => {
    const { db, env, outcomes } = await seed();
    const lost = outcomes[6] as { status: 'added'; trackId: number };
    const [, second] = await albumsOf(db);

    // Album: the song joins it and is credited to the album's artist too; an album without a cover
    // adopts the song's.
    expect(
      await placeImported(db, lost.trackId, { kind: 'album', albumId: second!.id, name: 'Second' }),
    ).toBe(true);
    expect((await getTrack(db, lost.trackId))!).toMatchObject({
      album: 'Second',
      artist: 'Mystery Artist, Band B',
    });
    await placeImported(db, (outcomes[0] as { trackId: number }).trackId, {
      kind: 'album',
      albumId: second!.id,
      name: 'Second',
    });
    expect((await getAlbum(db, second!.id))!.artwork).toBe('artwork/0.jpg');
    // A song with no artist takes the album's.
    const gamma = (outcomes[2] as { trackId: number }).trackId;
    await updateTracks(db, [gamma], { artist: '' });
    const [first] = await albumsOf(db);
    await placeImported(db, gamma, { kind: 'album', albumId: first!.id, name: 'First' });
    expect((await getTrack(db, gamma))!.artist).toBe('Band A');

    // Artist: the song takes the artist.
    const bandA = (await listArtists(db)).find((a) => a.name === 'Band A')!;
    await placeImported(db, lost.trackId, { kind: 'artist', artistId: bandA.id, name: 'Band A' });
    expect((await getTrack(db, lost.trackId))!.artist).toBe('Band A');

    // Playlist: a re-imported duplicate is added once.
    const pid = await createPlaylist(db, 'Mix', 'manual');
    const dup = await importOne(env, { uri: 'dup.mp3', name: 'dup.mp3' });
    expect(dup).toMatchObject({
      status: 'duplicate',
      trackId: (outcomes[0] as { trackId: number }).trackId,
    });
    const dest = { kind: 'playlist' as const, playlistId: pid, name: 'Mix' };
    await placeImported(db, (dup as { trackId: number }).trackId, dest);
    await placeImported(db, (dup as { trackId: number }).trackId, dest);
    expect(await manualEntries(db, pid)).toHaveLength(1);

    // Gone destinations are reported.
    expect(await placeImported(db, lost.trackId, { kind: 'album', albumId: 9999, name: 'x' })).toBe(
      false,
    );
  });

  it('creates a new album or artist on the first imported song', async () => {
    const { db, outcomes } = await seed();
    const [alpha, , gamma] = outcomes.map((o) => (o as { trackId: number }).trackId);
    // Songs by different artists still end up in one new album.
    const dest = { kind: 'newAlbum' as const, name: 'Road Mix' };
    await placeImported(db, alpha!, dest);
    await placeImported(db, gamma!, dest);
    const a = await getTrack(db, alpha!);
    const g = await getTrack(db, gamma!);
    expect(a!.album).toBe('Road Mix');
    expect(g!.albumId).toBe(a!.albumId);
    // The new album adopts the cover of the first song's old album.
    expect((await getAlbum(db, a!.albumId!))!.artwork).toBe('artwork/0.jpg');

    await placeImported(db, gamma!, { kind: 'newArtist', name: 'Night Owls' });
    expect((await getTrack(db, gamma!))!.artist).toBe('Night Owls');
  });
});

describe('multiple artists', () => {
  it('splits credits on commas and "feat." but keeps band names whole', () => {
    expect(splitArtists('Demi Lovato, Sirah')).toEqual(['Demi Lovato', 'Sirah']);
    expect(splitArtists('A; B feat. C')).toEqual(['A', 'B', 'C']);
    expect(splitArtists('A (ft. B, C)')).toEqual(['A', 'B', 'C']);
    expect(splitArtists('Simon & Garfunkel')).toEqual(['Simon & Garfunkel']);
    expect(splitArtists('AC/DC')).toEqual(['AC/DC']);
    expect(splitArtists('Tyler, The Creator, Kali Uchis')).toEqual([
      'Tyler, The Creator',
      'Kali Uchis',
    ]);
    expect(splitArtists(' a ,A,  ')).toEqual(['a']);
    expect(featuredInTitle('Waitin for You ft. Sirah (Official Video)')).toEqual(['Sirah']);
    expect(featuredInTitle('Kingdom Come (feat. Iggy Azalea)')).toEqual(['Iggy Azalea']);
    expect(featuredInTitle('Featuring Nobody')).toEqual([]);
  });

  it('lists each credited artist separately and keeps the credit for display', async () => {
    const db = await testDb();
    const env = fakeEnv(
      db,
      new Map([
        ['duet.mp3', song('Duet ft. Guest', 'Ana, Ben', 'Pair')],
        ['solo.mp3', song('Solo', 'Ana', 'Pair', { salt: 1 })],
      ]),
    );
    const [duet] = await Promise.all([importOne(env, { uri: 'duet.mp3', name: 'duet.mp3' })]);
    await importOne(env, { uri: 'solo.mp3', name: 'solo.mp3' });
    const id = (duet as { trackId: number }).trackId;
    expect((await getTrack(db, id))!.artist).toBe('Ana, Ben');
    const artists = await listArtists(db);
    expect(artists.map((a) => [a.name, a.trackCount])).toEqual([
      ['Ana', 2],
      ['Ben', 1],
      ['Guest', 1],
    ]);
    const ben = artists.find((a) => a.name === 'Ben')!;
    expect((await artistTracks(db, ben.id)).map((t) => t.title)).toEqual(['Duet ft. Guest']);
    expect((await trackArtists(db, id)).map((a) => a.name)).toEqual(['Ana', 'Ben', 'Guest']);
    // Smart rules match any credited artist.
    const rows = await queryRules(db, {
      root: { match: 'all', rules: [{ field: 'artist', op: 'is', value: 'ben' }] },
    });
    expect(rows.map((t) => t.id)).toEqual([id]);

    // Editing the credit relinks, and artists left without songs disappear.
    await updateTracks(db, [id], { artist: 'Ana', title: 'Duet' });
    expect((await listArtists(db)).map((a) => a.name)).toEqual(['Ana']);
  });
});

describe('singles', () => {
  it('files songs without an album as singles and tells singles and EPs from albums', async () => {
    const db = await testDb();
    const bare = (title: string, year: string, salt: number) =>
      cat(
        id3v2([
          textFrame('TIT2', title),
          textFrame('TPE1', 'Ana'),
          textFrame('TYER', year),
          apicFrame(JPEG),
        ]),
        mp3Frames(10, 2000 + salt),
      );
    const files: Files = new Map([
      ['solo.mp3', bare('Solo', '2019', 1)],
      ['duo.mp3', bare('Duo', '2021', 2)],
      ['ep.mp3', song('One', 'Ana', 'Night - EP', { salt: 3 })],
      ['wave.mp3', song('Wave (feat. Bo)', 'Ana', 'Wave', { salt: 4 })],
      ['home.mp3', song('Home', 'Ana', 'Home Album', { salt: 5 })],
    ]);
    const env = fakeEnv(db, files);
    const ids: Record<string, number> = {};
    for (const name of [...files.keys()]) {
      const out = await importOne(env, { uri: name, name });
      if (out.status === 'added') ids[name] = out.trackId;
    }
    const types = () =>
      listAlbums(db).then((l) => Object.fromEntries(l.map((a) => [a.title, a.releaseType])));
    expect(await types()).toEqual({
      Solo: 'single',
      Duo: 'single',
      'Night - EP': 'ep',
      Wave: 'single',
      'Home Album': 'album',
    });
    // Each single has its own cover and year (they used to share one "Unknown Album").
    expect(env.art).toHaveLength(2);
    const solo = (await listAlbums(db)).find((a) => a.title === 'Solo')!;
    expect(solo).toMatchObject({ year: 2019, artwork: 'artwork/0.jpg' });

    // Reset to original keeps a song without an album a single.
    await updateTracks(db, [ids['solo.mp3']!], { album: 'Greatest Hits' });
    expect((await getTrack(db, ids['solo.mp3']!))!.album).toBe('Greatest Hits');
    await resetTracks(db, [ids['solo.mp3']!]);
    expect((await getTrack(db, ids['solo.mp3']!))!.album).toBe('Solo');
    expect((await types()).Solo).toBe('single');

    // The user has the last word.
    const wave = (await listAlbums(db)).find((a) => a.title === 'Wave')!;
    await updateAlbum(db, wave.id, { single: false });
    expect((await types()).Wave).toBe('album');
  });

  it('splits songs filed under "Unknown Album" into singles named after them', async () => {
    const db = await testDb();
    let n = 0;
    const add = async (title: string, albumId: number, year: number) =>
      insertTrack(db, {
        filePath: `music/${++n}.mp3`,
        fileHash: `h${n}`,
        originalName: `${title}.mp3`,
        format: 'mp3',
        size: 1,
        duration: 200,
        title,
        artistId: await upsertArtist(db, 'Ana'),
        albumId,
        year,
        addedAt: n,
        originalTags: {
          title,
          artist: 'Ana',
          album: UNKNOWN_ALBUM,
          albumArtist: 'Ana',
          genres: [],
          trackNo: null,
          discNo: null,
          year,
          composer: null,
        },
      });
    const shared = await upsertAlbum(db, {
      title: UNKNOWN_ALBUM,
      albumArtist: 'Ana',
      year: 2015,
      addedAt: 0,
    });
    await db.run("UPDATE albums SET artwork_path = 'artwork/first.jpg' WHERE id = ?", [shared.id]);
    const a = await add('Early', shared.id, 2015);
    const b = await add('Late', shared.id, 2020);
    const lone = await upsertAlbum(db, { title: UNKNOWN_ALBUM, albumArtist: 'Bo', addedAt: 0 });
    await db.run("UPDATE albums SET artwork_path = 'artwork/bo.jpg' WHERE id = ?", [lone.id]);
    const c = await add('Only', lone.id, 2018);

    expect(await splitUnknownAlbums(db)).toBe(3);
    expect(await splitUnknownAlbums(db)).toBe(0);
    const albums = await listAlbums(db);
    expect(albums.map((x) => [x.title, x.year, x.releaseType])).toEqual([
      ['Early', 2015, 'single'],
      ['Late', 2020, 'single'],
      ['Only', 2018, 'single'],
    ]);
    expect((await getTrack(db, a))!.album).toBe('Early');
    // A shared cover belonged to one of the songs: the others read theirs from their files.
    expect((await getTrack(db, c))!.artwork).toBe('artwork/bo.jpg');
    expect((await singlesMissingArtwork(db)).map((s) => s.albumId)).toEqual([
      (await getTrack(db, a))!.albumId,
      (await getTrack(db, b))!.albumId,
    ]);
  });
});

describe('remix limits', () => {
  it('keeps one evolution per artist and one remix per album, and every custom mix', async () => {
    const db = await testDb();
    const artistId = await upsertArtist(db, 'Ana');
    const album = await upsertAlbum(db, { title: 'LP', albumArtist: 'Ana', addedAt: 0 });
    let n = 0;
    const remix = async (kind: 'mix' | 'evolution' | 'album', at: number, artist = artistId) => {
      const trackId = await insertTrack(db, {
        filePath: `music/r${++n}.m4a`,
        fileHash: `r${n}`,
        originalName: 'r.m4a',
        format: 'm4a',
        size: 1,
        duration: 200,
        title: `Remix ${n}`,
        artistId,
        albumId: album.id,
        addedAt: at,
        originalTags: {
          title: 'r',
          artist: 'Ana',
          album: 'LP',
          albumArtist: 'Ana',
          genres: [],
          trackNo: null,
          discNo: null,
          year: null,
          composer: null,
        },
      });
      await addRemix(db, {
        trackId,
        kind,
        artistId: kind === 'evolution' ? artist : null,
        albumId: kind === 'album' ? album.id : null,
        sources: [],
        keepOrder: false,
        plan: {} as never,
        seed: 1,
        createdAt: at,
      });
      return trackId;
    };
    const oldEvo = await remix('evolution', 1);
    const newEvo = await remix('evolution', 2);
    const otherArtist = await remix('evolution', 1, await upsertArtist(db, 'Bo'));
    const oldAlbum = await remix('album', 1);
    const newAlbum = await remix('album', 3);
    await remix('mix', 1);
    await remix('mix', 2);
    expect((await replacedRemixTracks(db)).sort()).toEqual([oldEvo, oldAlbum].sort());
    expect([newEvo, otherArtist, newAlbum]).not.toContain(oldEvo);
  });
});

describe('edits follow through', () => {
  async function addRemixOf(
    db: ImportEnv['db'],
    kind: 'evolution' | 'album',
    title: string,
    chapters: { trackId: number; title: string; artist: string; caption?: string }[],
    albumId: number | null = null,
  ) {
    const trackId = await insertTrack(db, {
      filePath: `music/${title}.m4a`,
      fileHash: `remix:${title}`,
      originalName: `remix-${title}.m4a`,
      format: 'm4a',
      size: 1,
      duration: 300,
      title,
      artistId: await upsertArtist(db, 'musica'),
      albumId: (
        await upsertAlbum(db, { title: 'musica Remixes', albumArtist: 'musica', addedAt: 0 })
      ).id,
      addedAt: 0,
      originalTags: {
        title,
        artist: 'musica',
        album: 'musica Remixes',
        albumArtist: 'musica',
        genres: [],
        trackNo: null,
        discNo: null,
        year: null,
        composer: null,
      },
    });
    await addRemix(db, {
      trackId,
      kind,
      artistId: null,
      albumId,
      sources: chapters.map((c) => c.trackId),
      keepOrder: true,
      plan: {
        clips: [],
        chapters: chapters.map((c, i) => ({ ...c, song: i, at: i * 60, transition: 'start' })),
      } as never,
      seed: 1,
      createdAt: 0,
    });
    return trackId;
  }
  const chaptersOf = async (db: ImportEnv['db'], trackId: number) =>
    (
      JSON.parse(
        (await db.get<{ plan: string }>('SELECT plan FROM remixes WHERE track_id = ?', [trackId]))!
          .plan,
      ) as { chapters: { title: string; caption?: string }[] }
    ).chapters;

  it('updates remixes and looks renamed songs up again', async () => {
    const { db, outcomes } = await seed();
    const [alpha, beta] = [outcomes[0], outcomes[1]].map(
      (o) => (o as { trackId: number }).trackId,
    ) as [number, number];
    const album = (await getTrack(db, alpha))!.albumId!;
    const evo = await addRemixOf(db, 'evolution', 'Band A: Evolution', [
      { trackId: alpha, title: 'Alpha', artist: 'Band A', caption: '1994 · First' },
      { trackId: beta, title: 'Beta', artist: 'Band A', caption: '1994' },
    ]);
    const albumRemix = await addRemixOf(
      db,
      'album',
      'First: Album Remix',
      [
        { trackId: alpha, title: 'Alpha', artist: 'Band A' },
        { trackId: beta, title: 'Beta', artist: 'Band A' },
      ],
      album,
    );
    // What was found online for Alpha under its old title.
    await db.run(
      "INSERT INTO track_online (track_id, looked_up_at, status, genres) VALUES (?, 1, 'found', ?)",
      [alpha, JSON.stringify(['Grunge'])],
    );
    await addGenreToTracks(db, [alpha], 'Grunge');
    await setLyrics(db, alpha, 'online', '[00:01.00]old words');
    await db.run("INSERT INTO lyrics_online (track_id, tried_at, result) VALUES (?, 1, 'found')", [
      alpha,
    ]);
    const seen: SongsEdited[] = [];
    const off = onSongsEdited((e) => seen.push(e));

    await updateTracks(db, [alpha], { title: 'Alpha (Remaster)' });
    expect((await chaptersOf(db, evo))[0]).toMatchObject({
      title: 'Alpha (Remaster)',
      caption: '1994 · First',
    });
    expect(await db.get('SELECT 1 FROM track_online WHERE track_id = ?', [alpha])).toBeNull();
    expect(await db.get('SELECT 1 FROM lyrics_online WHERE track_id = ?', [alpha])).toBeNull();
    expect((await getLyrics(db, alpha))!.source).toBe('embedded');
    expect((await trackGenres(db, alpha)).map((g) => g.name)).toEqual(['Rock']);
    expect(seen).toEqual([{ songs: [alpha], identity: [alpha] }]);

    // A new year: the era follows; the song is still the same one online.
    await db.run(
      "INSERT INTO track_online (track_id, looked_up_at, status) VALUES (?, 1, 'found')",
      [beta],
    );
    await updateTracks(db, [beta], { year: 1995 });
    expect((await chaptersOf(db, evo))[1]!.caption).toBe('1995');
    expect(await db.get('SELECT 1 FROM track_online WHERE track_id = ?', [beta])).not.toBeNull();
    expect(seen[1]).toEqual({ songs: [beta], identity: [] });

    // A renamed album: its remix and the evolution's era follow.
    await updateAlbum(db, album, { title: 'Firstborn' });
    expect((await getTrack(db, albumRemix))!.title).toBe('Firstborn: Album Remix');
    expect((await chaptersOf(db, evo))[0]!.caption).toBe('1994 · Firstborn');
    off();
  });

  it('drops a remix’s lyrics when its songs have none to give', async () => {
    const { db, outcomes } = await seed();
    const alpha = (outcomes[0] as { trackId: number }).trackId;
    const remix = await addRemixOf(db, 'evolution', 'Evo', [
      { trackId: alpha, title: 'Alpha', artist: 'Band A' },
    ]);
    await setLyrics(db, remix, 'generated', '[00:01.00]a\n[00:02.00]b\n[00:03.00]c\n[00:04.00]d');
    expect(await refreshRemixLyrics(db, [alpha])).toBe(1);
    expect(await getLyrics(db, remix)).toBeNull();
  });
});

describe('pins', () => {
  it('lists pinned albums and artists first', async () => {
    const { db } = await seed();
    const second = (await listAlbums(db)).find((a) => a.title === 'Second')!;
    await setPinned(db, 'album', second.id, true);
    expect((await listAlbums(db)).map((a) => [a.title, !!a.pinnedAt])).toEqual([
      ['Second', true],
      ['First', false],
      ['Lost Song', false],
    ]);
    const mystery = (await listArtists(db)).find((a) => a.name === 'Mystery Artist')!;
    await setPinned(db, 'artist', mystery.id, true);
    expect((await listArtists(db)).map((a) => a.name)).toEqual([
      'Mystery Artist',
      'Band A',
      'Band B',
    ]);
    await setPinned(db, 'artist', mystery.id, false);
    expect((await listArtists(db))[0]!.name).toBe('Band A');
  });
});

describe('songs without an album', () => {
  const bare = (title: string, artist: string, year: string, salt: number) =>
    cat(
      id3v2([textFrame('TIT2', title), textFrame('TPE1', artist), textFrame('TYER', year)]),
      mp3Frames(10, 3000 + salt),
    );
  const importAll = async (db: Awaited<ReturnType<typeof testDb>>, files: Files) => {
    const env = fakeEnv(db, files);
    const out: Record<string, number> = {};
    for (const name of [...files.keys()]) {
      const r = await importOne(env, { uri: name, name });
      if (r.status === 'added') out[name] = r.trackId;
    }
    return { out, env };
  };

  it('gives same-titled songs their own single each (exact copies stay deduplicated)', async () => {
    const db = await testDb();
    const files: Files = new Map([
      ['solo.mp3', bare('Solo', 'Ana', '2021', 1)],
      ['solo-live.mp3', bare('Solo', 'Ana', '2022', 2)],
    ]);
    const { out, env } = await importAll(db, files);
    const a = (await getTrack(db, out['solo.mp3']!))!;
    const b = (await getTrack(db, out['solo-live.mp3']!))!;
    expect(a.albumId).not.toBe(b.albumId);
    expect(
      (await listAlbums(db)).map((x) => [x.title, x.year, x.trackCount, x.releaseType]),
    ).toEqual([
      ['Solo', 2021, 1, 'single'],
      ['Solo', 2022, 1, 'single'],
    ]);
    files.set('copy.mp3', bare('Solo', 'Ana', '2021', 1));
    expect((await importOne(env, { uri: 'copy.mp3', name: 'copy.mp3' })).status).toBe('duplicate');
  });

  it("follows the song's title, artist and year unless the release was renamed", async () => {
    const db = await testDb();
    const { out } = await importAll(
      db,
      new Map([
        ['solo.mp3', bare('Solo', 'Ana', '2021', 1)],
        ['album.mp3', song('Solo', 'Ana', 'Solo', { salt: 9 })],
      ]),
    );
    const id = out['solo.mp3']!;
    const albumId = (await getTrack(db, id))!.albumId!;
    await updateTracks(db, [id], { title: 'Renamed Solo', artist: 'Bo', year: 2025 });
    expect(await getAlbum(db, albumId)).toMatchObject({
      title: 'Renamed Solo',
      albumArtist: 'Bo',
      year: 2025,
      releaseType: 'single',
    });
    expect((await listArtists(db)).map((a) => a.name)).toEqual(['Ana', 'Bo']);

    // A release title of its own stays; the year still follows.
    await updateAlbum(db, albumId, { title: 'Bo Sessions' });
    await updateTracks(db, [id], { title: 'Again', year: 2026 });
    expect(await getAlbum(db, albumId)).toMatchObject({ title: 'Bo Sessions', year: 2026 });

    // Reset to original: the same single, named after the song again.
    await resetTracks(db, [id]);
    expect(await getAlbum(db, albumId)).toMatchObject({
      title: 'Solo',
      albumArtist: 'Ana',
      year: 2021,
      releaseType: 'single',
    });
    // Editing only the year of the single doesn't merge it into the album also called Solo.
    expect(await updateAlbum(db, albumId, { year: 2020 })).toBe(albumId);
    expect((await listAlbums(db)).filter((a) => a.title === 'Solo')).toHaveLength(2);
  });

  it('splits singles that same-titled songs ended up sharing', async () => {
    const db = await testDb();
    const shared = await upsertAlbum(db, {
      title: 'Solo',
      albumArtist: 'Ana',
      year: 2022,
      addedAt: 0,
      single: true,
    });
    const mixed = await upsertAlbum(db, {
      title: 'Wave',
      albumArtist: 'Ana',
      addedAt: 0,
      single: true,
    });
    let n = 0;
    const add = async (title: string, albumId: number, year: number, album = '') =>
      insertTrack(db, {
        filePath: `music/${++n}.mp3`,
        fileHash: `s${n}`,
        originalName: 'x.mp3',
        format: 'mp3',
        size: 1,
        duration: 200,
        title,
        artistId: await upsertArtist(db, 'Ana'),
        albumId,
        year,
        addedAt: n,
        originalTags: {
          title,
          artist: 'Ana',
          album,
          albumArtist: 'Ana',
          genres: [],
          trackNo: null,
          discNo: null,
          year,
          composer: null,
        },
      });
    const first = await add('Solo', shared.id, 2021);
    const second = await add('Solo', shared.id, 2022);
    // Put together on purpose (another title): left alone.
    await add('Wave', mixed.id, 2020);
    await add('Wave (Remix)', mixed.id, 2020);

    expect(await splitSharedSingles(db)).toBe(1);
    expect(await splitSharedSingles(db)).toBe(0);
    expect((await getTrack(db, first))!.albumId).toBe(shared.id);
    expect((await getAlbum(db, shared.id))!.year).toBe(2021);
    const own = (await getTrack(db, second))!;
    expect(own.albumId).not.toBe(shared.id);
    expect(await getAlbum(db, own.albumId!)).toMatchObject({
      title: 'Solo',
      year: 2022,
      releaseType: 'single',
    });
    expect((await singlesMissingArtwork(db)).map((s) => s.albumId)).toContain(own.albumId);
  });
});

describe('album merges', () => {
  it('keep one album remix (and every custom mix), deleting the replaced one', async () => {
    const db = await testDb();
    const artistId = await upsertArtist(db, 'Ana');
    const lp = await upsertAlbum(db, { title: 'LP', albumArtist: 'Ana', addedAt: 0 });
    const lp2 = await upsertAlbum(db, { title: 'LP 2', albumArtist: 'Ana', addedAt: 0 });
    const remixes = await upsertAlbum(db, { title: 'Remixes', albumArtist: 'Ana', addedAt: 0 });
    let n = 0;
    const track = (title: string, albumId: number) =>
      insertTrack(db, {
        filePath: `music/m${++n}.mp3`,
        fileHash: `m${n}`,
        originalName: 'm.mp3',
        format: 'mp3',
        size: 1,
        duration: 200,
        title,
        artistId,
        albumId,
        addedAt: n,
        originalTags: {
          title,
          artist: 'Ana',
          album: 'LP',
          albumArtist: 'Ana',
          genres: [],
          trackNo: null,
          discNo: null,
          year: null,
          composer: null,
        },
      });
    const a = await track('A', lp.id);
    const b = await track('B', lp2.id);
    const remix = async (
      kind: 'album' | 'mix',
      albumId: number | null,
      title: string,
      at: number,
    ) => {
      const trackId = await track(title, remixes.id);
      await addRemix(db, {
        trackId,
        kind,
        artistId: null,
        albumId,
        sources: [a, b],
        keepOrder: true,
        plan: { clips: [], chapters: [] } as never,
        seed: 1,
        createdAt: at,
      });
      return trackId;
    };
    const older = await remix('album', lp.id, 'LP: Album Remix', 1);
    const newer = await remix('album', lp2.id, 'LP 2: Album Remix', 2);
    const mix = await remix('mix', null, 'My Mix', 0);
    const seen: { ids: number[]; paths: string[]; by: number | null }[] = [];
    const off = onRemixesReplaced((e) => seen.push(e));
    try {
      // Renaming LP to LP 2 merges them (db.tx in the test db throws if it nests).
      expect(await updateAlbum(db, lp.id, { title: 'LP 2' })).toBe(lp2.id);
    } finally {
      off();
    }
    expect((await listRemixTracks(db)).map((t) => t.id).sort()).toEqual([mix, newer].sort());
    expect(await replacedRemixTracks(db)).toEqual([]);
    expect(await getTrack(db, older)).toBeNull();
    expect(seen).toEqual([{ ids: [older], paths: ['music/m3.mp3'], by: newer }]);
    expect((await getTrack(db, newer))!.title).toBe('LP 2: Album Remix');
  });
});

describe('search names', () => {
  it('finds albums, artists and genres regardless of accents', async () => {
    const db = await testDb();
    const env = fakeEnv(
      db,
      new Map([['f.mp3', song('Formation', 'Beyoncé', 'Lemonade', { genre: 'Música Latina' })]]),
    );
    await importOne(env, { uri: 'f.mp3', name: 'f.mp3' });
    const r = await search(db, 'beyonce');
    expect(r.artists.map((x) => x.name)).toEqual(['Beyoncé']);
    expect(r.albums.map((x) => x.title)).toEqual(['Lemonade']);
    expect((await search(db, 'MUSICA')).genres.map((g) => g.name)).toEqual(['Música Latina']);
    expect((await search(db, 'lemonade')).albums).toHaveLength(1);
  });
});

describe('launch repairs', () => {
  it('run once per library', async () => {
    const db = await testDb();
    expect(await getSetting(db, 'repairs_version', 0)).toBe(REPAIRS_VERSION);
    const unknown = await upsertAlbum(db, { title: UNKNOWN_ALBUM, albumArtist: 'Ana', addedAt: 0 });
    const id = await insertTrack(db, {
      filePath: 'music/u.mp3',
      fileHash: 'u',
      originalName: 'u.mp3',
      format: 'mp3',
      size: 1,
      duration: 200,
      title: 'Lost',
      artistId: await upsertArtist(db, 'Ana'),
      albumId: unknown.id,
      addedAt: 0,
      originalTags: {
        title: 'Lost',
        artist: 'Ana',
        album: UNKNOWN_ALBUM,
        albumArtist: 'Ana',
        genres: [],
        trackNo: null,
        discNo: null,
        year: null,
        composer: null,
      },
    });
    await migrate(db);
    expect((await getTrack(db, id))!.album).toBe(UNKNOWN_ALBUM);
    await setSetting(db, 'repairs_version', 0);
    await migrate(db);
    expect((await getTrack(db, id))!.album).toBe('Lost');
    expect(await getSetting(db, 'repairs_version', 0)).toBe(REPAIRS_VERSION);
  });
});

describe('release as singles', () => {
  it('makes each song its own single with its year and cover, skips singles, and undoes', async () => {
    const db = await testDb();
    const files: Files = new Map([
      ['a.mp3', song('Echo', 'Ana', 'Live', { year: '2019', salt: 1 })],
      ['b.mp3', song('Echo', 'Ana', 'Live', { salt: 2 })],
      ['c.mp3', song('Stay', 'Ana', 'Live', { year: '2019', salt: 3 })],
    ]);
    const env = fakeEnv(db, files);
    const ids: number[] = [];
    for (const name of [...files.keys()]) {
      const r = await importOne(env, { uri: name, name });
      if (r.status === 'added') ids.push(r.trackId);
    }
    const live = (await getTrack(db, ids[0]!))!.albumId!;
    await db.run("UPDATE albums SET artwork_path = 'artwork/live.jpg', year = 2018 WHERE id = ?", [
      live,
    ]);
    const { singles, previous } = await releaseAsSingles(db, [ids[0]!, ids[1]!]);
    expect(singles.map((x) => x.hasArtwork)).toEqual([true, true]);
    const a = (await getTrack(db, ids[0]!))!;
    const b = (await getTrack(db, ids[1]!))!;
    // Same-titled songs still get a single each; a song without a year takes its album's.
    expect(a.albumId).not.toBe(b.albumId);
    expect(await getAlbum(db, a.albumId!)).toMatchObject({
      title: 'Echo',
      albumArtist: 'Ana',
      year: 2019,
      artwork: 'artwork/live.jpg',
      releaseType: 'single',
    });
    expect((await getAlbum(db, b.albumId!))!.year).toBe(2018);
    expect((await getTrack(db, ids[2]!))!.albumId).toBe(live);

    // Already their own single: nothing to do.
    expect((await releaseAsSingles(db, [ids[0]!])).singles).toEqual([]);

    // Releasing the album's last song removes the album; Undo brings it back as it was.
    const last = await releaseAsSingles(db, [ids[2]!]);
    expect(await getAlbum(db, live)).toBeNull();
    await undoAlbumMove(db, last.previous);
    await undoAlbumMove(db, previous);
    for (const id of ids) expect((await getTrack(db, id))!.albumId).toBe(live);
    expect(await getAlbum(db, live)).toMatchObject({
      title: 'Live',
      trackCount: 3,
      artwork: 'artwork/live.jpg',
      releaseType: 'album',
    });
    expect((await listAlbums(db)).map((x) => x.title)).toEqual(['Live']);
  });
});

describe('imports that are not audio', () => {
  it('skips them with a reason and keeps them out of the library', async () => {
    const db = await testDb();
    const files: Files = new Map([
      ['broken.wav', new TextEncoder().encode('not a wave file')],
      ['fake.mp3', cat(id3v2([textFrame('TIT2', 'Fake')]), new Uint8Array(300))],
      // Real audio with a damaged tag still imports.
      ['ok.mp3', cat(id3v2([['TIT2', new Uint8Array([9])]]), mp3Frames(5))],
    ]);
    const env = fakeEnv(db, files);
    const out = [];
    for (const name of [...files.keys()]) out.push(await importOne(env, { uri: name, name }));
    expect(out.map((o) => o.status)).toEqual(['invalid', 'invalid', 'added']);
    expect(out[0]).toEqual({ status: 'invalid', reason: 'Not a WAVE file' });
    expect(skipReason(out[1]!)).toBe('No audio found in the file');
    expect(skipReason(out[2]!)).toBeNull();
    expect((await listTracks(db)).map((t) => t.originalName)).toEqual(['ok.mp3']);
    expect(await listAlbums(db)).toHaveLength(1);
    expect(env.discarded).toHaveLength(2);
  });
});
