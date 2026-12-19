import {
  addGenreToTracks,
  albumTracks,
  cleanupOrphans,
  deleteTracks,
  getAlbum,
  getTrack,
  listAlbums,
  listArtists,
  listGenres,
  queryRules,
  recordPlay,
  resetAlbum,
  resetTracks,
  search,
  setFavorite,
  setTrackArtwork,
  trackGenres,
  updateAlbum,
  updateTracks,
} from '../db/repos/library';
import { getLyrics, matchLyricsFile, setLyrics } from '../db/repos/lyrics';
import {
  addToPlaylist,
  createPlaylist,
  getPlaylist,
  listPlaylists,
  manualEntries,
  playlistTracks,
  reorderEntries,
} from '../db/repos/playlists';
import { getSetting, setSetting } from '../db/repos/settings';
import { migrate, SCHEMA_VERSION } from '../db/migrations';
import { importOne, type ImportEnv, metaFromFilename } from '../import/pipeline';
import { memorySource } from '../lib/bytes';
import { collectionFromKey, collectionTracks, listCollections } from '../playlists/collections';
import { apicFrame, cat, id3v2, JPEG, mp3Frames, textFrame, usltFrame } from './fixtures/audio';
import { testDb } from './fixtures/db';

type Files = Map<string, Uint8Array>;

function fakeEnv(db: ImportEnv['db'], files: Files, now = 1_700_000_000_000): ImportEnv & { art: string[]; discarded: string[] } {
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

const song = (title: string, artist: string, album: string, opts: { genre?: string; year?: string; track?: string; art?: boolean; lyrics?: string; salt?: number } = {}) =>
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
    ['a.mp3', song('Alpha', 'Band A', 'First', { genre: 'Rock', year: '1994', track: '1', art: true, lyrics: '[00:01.00]Hi' })],
    ['b.mp3', song('Beta', 'Band A', 'First', { genre: 'Rock', year: '1994', track: '2', art: true, salt: 1 })],
    ['c.mp3', song('Gamma', 'Band B', 'Second', { genre: 'Jazz', year: '2003', salt: 2 })],
    ['d.mp3', song('Delta', 'Band B', 'Second', { genre: 'Jazz;Rock', year: '2005', salt: 3 })],
    ['dup.mp3', song('Alpha', 'Band A', 'First', { genre: 'Rock', year: '1994', track: '1', art: true, lyrics: '[00:01.00]Hi' })],
    ['notes.txt', new Uint8Array(10)],
    ['05 - Mystery Artist - Lost Song.mp3', mp3Frames(5)],
  ]);
  const env = fakeEnv(db, files);
  const outcomes = [];
  for (const name of ['a.mp3', 'b.mp3', 'c.mp3', 'd.mp3', 'dup.mp3', 'notes.txt', '05 - Mystery Artist - Lost Song.mp3'])
    outcomes.push(await importOne(env, { uri: name, name }));
  return { db, env, outcomes };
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
    expect(outcomes.map((o) => o.status)).toEqual(['added', 'added', 'added', 'added', 'duplicate', 'unsupported', 'added']);
    expect(env.discarded).toEqual(['staging/8']);
    // Artwork saved once per album.
    expect(env.art).toHaveLength(1);

    const albums = await listAlbums(db);
    expect(albums.map((a) => [a.title, a.trackCount])).toEqual([
      ['First', 2],
      ['Second', 2],
      ['Unknown Album', 1],
    ]);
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
    await updateTracks(db, [id], { title: 'Gamma (Live)', artist: 'Band C', album: 'Live', genres: ['Live', 'Jazz'] });
    let t = await getTrack(db, id);
    expect(t).toMatchObject({ title: 'Gamma (Live)', artist: 'Band C', album: 'Live', albumArtist: 'Band C' });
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

  it('renames an album, merges on collision and resets', async () => {
    const { db } = await seed();
    const [first, second] = await listAlbums(db);
    await updateAlbum(db, second!.id, { title: 'Second (Deluxe)', year: 2010 });
    expect((await getAlbum(db, second!.id))!.title).toBe('Second (Deluxe)');
    expect((await albumTracks(db, second!.id)).every((t) => t.year === 2010)).toBe(true);
    expect((await search(db, 'deluxe')).tracks).toHaveLength(2);

    // Rename "First" so it collides with "Second (Deluxe)" by Band B → merge.
    const merged = await updateAlbum(db, first!.id, { title: 'Second (Deluxe)', albumArtist: 'Band B' });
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
    expect(await getTrack(db, a!.id)).toMatchObject({ artwork: 'artwork/song.jpg', ownArtwork: 'artwork/song.jpg' });
    expect(JSON.parse((await getTrack(db, a!.id))!.palette!)).toEqual({ bg: '#111', fg: '#eee' });
    expect(await getTrack(db, b!.id)).toMatchObject({ artwork: album!.artwork, ownArtwork: null });

    await resetTracks(db, [a!.id]);
    expect(await getTrack(db, a!.id)).toMatchObject({ ownArtwork: null, artwork: album!.artwork });
  });

  it('bulk-assigns genres, favorites, plays and deletes', async () => {
    const { db, outcomes } = await seed();
    const ids = outcomes.filter((o) => o.status === 'added').map((o) => (o as { trackId: number }).trackId);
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
});

describe('search', () => {
  it('matches prefixes across fields, ignoring diacritics', async () => {
    const { db } = await seed();
    expect((await search(db, 'gam')).tracks.map((t) => t.title)).toEqual(['Gamma']);
    expect((await search(db, 'band b jazz')).tracks.map((t) => t.title).sort()).toEqual(['Delta', 'Gamma']);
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
          { match: 'any', rules: [{ field: 'year', op: 'lt', value: 2000 }, { field: 'title', op: 'startsWith', value: 'Del' }] },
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
    const recent = await queryRules(db, { root: { match: 'all', rules: [{ field: 'lastPlayedAt', op: 'inLast', value: 7 }] } });
    expect(recent.map((r) => r.id)).toEqual([id]);
    const never = await queryRules(db, { root: { match: 'all', rules: [{ field: 'lastPlayedAt', op: 'never' }] } });
    expect(never).toHaveLength(4);
    const favs = await queryRules(db, { root: { match: 'all', rules: [{ field: 'favorite', op: 'isTrue' }] } });
    expect(favs).toEqual([]);
  });

  it('rejects invalid rules', async () => {
    const { db } = await seed();
    await expect(queryRules(db, { root: { match: 'all', rules: [{ field: 'year', op: 'contains', value: 'x' }] } })).rejects.toThrow();
  });
});

describe('collections', () => {
  it('lists non-empty special albums with stable daily shuffles', async () => {
    const { db, outcomes } = await seed();
    await setFavorite(db, [(outcomes[0] as { trackId: number }).trackId], true);
    const cols = await listCollections(db);
    const keys = cols.map((c) => c.key);
    expect(keys).toEqual(expect.arrayContaining(['recently-added', 'favorites', 'never-played', 'decade-1990', 'decade-2000', 'genre-Rock']));
    expect(keys).not.toContain('most-played');
    expect(cols.find((c) => c.key === 'decade-1990')!.count).toBe(2);
    const mix = collectionFromKey('genre-Rock')!;
    const a = await collectionTracks(db, mix, 1e12);
    const b = await collectionTracks(db, mix, 1e12 + 1000);
    expect(a.map((t) => t.id)).toEqual(b.map((t) => t.id));
  });
});

describe('playlists', () => {
  it('manages manual and smart playlists', async () => {
    const { db, outcomes } = await seed();
    const ids = outcomes.filter((o) => o.status === 'added').map((o) => (o as { trackId: number }).trackId);
    const pid = await createPlaylist(db, 'Road Trip', 'manual');
    await addToPlaylist(db, pid, [ids[2]!, ids[0]!, ids[0]!]);
    let entries = await manualEntries(db, pid);
    expect(entries.map((e) => e.title)).toEqual(['Gamma', 'Alpha', 'Alpha']);
    await reorderEntries(db, pid, [entries[1]!.entryId, entries[2]!.entryId, entries[0]!.entryId]);
    entries = await manualEntries(db, pid);
    expect(entries.map((e) => e.title)).toEqual(['Alpha', 'Alpha', 'Gamma']);

    const sid = await createPlaylist(db, 'Jazz', 'smart', { root: { match: 'all', rules: [{ field: 'genre', op: 'is', value: 'Jazz' }] } });
    expect((await playlistTracks(db, (await getPlaylist(db, sid))!)).map((t) => t.title).sort()).toEqual(['Delta', 'Gamma']);
    const list = await listPlaylists(db);
    expect(list.map((p) => [p.name, p.trackCount])).toEqual(expect.arrayContaining([['Road Trip', 3], ['Jazz', 2]]));
  });
});

describe('lyrics + settings', () => {
  it('matches .lrc files and prefers synced lyrics', async () => {
    const { db, outcomes } = await seed();
    const c = (outcomes[2] as { trackId: number }).trackId;
    expect(await matchLyricsFile(db, 'c.lrc')).toBe(c);
    expect(await matchLyricsFile(db, 'Band B - Delta.lrc')).toBe((outcomes[3] as { trackId: number }).trackId);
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
