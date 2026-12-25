import {
  childrenOf,
  itemFor,
  pageOf,
  parseId,
  resolvePlay,
  resolveVoice,
  searchItems,
  trackChildId,
} from '../auto/tree';
import {
  insertTrack,
  recordPlay,
  setAlbumArtwork,
  setTrackGenres,
  upsertAlbum,
  upsertArtist,
} from '../db/repos/library';
import { addToPlaylist, createPlaylist } from '../db/repos/playlists';
import { testDb } from './fixtures/db';

async function seed() {
  const db = await testDb();
  const add = async (
    title: string,
    artist: string,
    album: string,
    trackNo: number,
    year: number,
    genre: string,
  ) => {
    const artistId = await upsertArtist(db, artist);
    const al = await upsertAlbum(db, { title: album, albumArtist: artist, year, addedAt: 1 });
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
      trackNo,
      year,
      addedAt: 1,
      originalTags: {
        title,
        artist,
        album,
        albumArtist: artist,
        genres: [genre],
        trackNo,
        discNo: null,
        year,
        composer: null,
      },
    });
    await setTrackGenres(db, id, [genre]);
    return { id, albumId: al.id };
  };
  const a2 = await add('Second', 'Band A', 'Alpha', 2, 1994, 'Rock');
  const a1 = await add('First', 'Band A', 'Alpha', 1, 1994, 'Rock');
  const b1 = await add('Ocean | Waves', 'Band B', 'Beta', 1, 2004, 'Jazz');
  await setAlbumArtwork(db, a1.albumId, 'artwork/a.jpg', null);
  return { db, a1, a2, b1 };
}

describe('auto media ids', () => {
  it('round-trips track ids even when the list contains separators', () => {
    const id = trackChildId('search:a|b', 3, 42);
    expect(parseId(id)).toEqual({ list: 'search:a|b', index: 3, trackId: 42 });
    expect(parseId('album:7')).toEqual({ list: 'album:7' });
  });
});

describe('auto browse tree', () => {
  it('lists home, albums, artists and playlists', async () => {
    const { db, a1 } = await seed();
    const pl = await createPlaylist(db, 'Drive', 'manual');
    await addToPlaylist(db, pl, [a1.id]);
    await createPlaylist(db, 'Jazz only', 'smart', {
      root: { match: 'all', rules: [{ field: 'genre', op: 'is', value: 'Jazz' }] },
    });

    const home = await childrenOf(db, 'home');
    expect(home[0]).toMatchObject({ id: 'shuffle', subtitle: '3 songs', playable: true });
    expect(
      home
        .filter((i) => i.group === 'Recently added')
        .map((i) => i.title)
        .sort(),
    ).toEqual(['Alpha', 'Beta']);

    const albums = await childrenOf(db, 'albums');
    expect(albums.map((a) => [a.title, a.artwork])).toEqual([
      ['Alpha', 'artwork/a.jpg'],
      ['Beta', null],
    ]);
    expect((await childrenOf(db, 'artists')).map((a) => a.title)).toEqual(['Band A', 'Band B']);
    expect((await childrenOf(db, 'playlists')).map((p) => p.subtitle).sort()).toEqual([
      '1 songs',
      'Smart · 1 songs',
    ]);
  });

  it('lists album tracks in disc/track order with resolvable ids', async () => {
    const { db, a1 } = await seed();
    const tracks = await childrenOf(db, `album:${a1.albumId}`);
    expect(tracks.map((t) => t.title)).toEqual(['First', 'Second']);
    const second = await resolvePlay(db, tracks[1]!.id);
    expect(second).toMatchObject({ index: 1, shuffle: false, context: 'Alpha' });
    expect(second!.tracks.map((t) => t.title)).toEqual(['First', 'Second']);
    expect(await itemFor(db, tracks[1]!.id)).toMatchObject({ title: 'Second', playable: true });
    expect(await childrenOf(db, tracks[1]!.id)).toEqual([]);
  });

  it('falls back to the track id when the list order changed', async () => {
    const { db, a1, a2 } = await seed();
    const stale = trackChildId(`album:${a1.albumId}`, 0, a2.id);
    expect((await resolvePlay(db, stale))!.index).toBe(1);
  });

  it('plays special albums, smart playlists and shuffle all', async () => {
    const { db, b1 } = await seed();
    await recordPlay(db, b1.id, true, Date.now());
    const recent = await resolvePlay(db, 'col:recently-played');
    expect(recent!.tracks.map((t) => t.id)).toEqual([b1.id]);
    const all = await resolvePlay(db, 'shuffle');
    expect(all).toMatchObject({ shuffle: true, index: 0 });
    expect(all!.tracks).toHaveLength(3);
    expect(await resolvePlay(db, 'album:999')).toBeNull();
  });

  it('searches and resolves voice requests', async () => {
    const { db } = await seed();
    const items = await searchItems(db, 'ocean');
    expect(items[0]).toMatchObject({ title: 'Ocean | Waves', type: 'track' });
    expect((await resolvePlay(db, items[0]!.id))!.tracks[0]!.title).toBe('Ocean | Waves');
    expect(await resolveVoice(db, 'alpha')).toMatchObject({ context: 'Alpha', index: 0 });
    expect((await resolveVoice(db, 'band b'))!.context).toBe('Band B');
    expect((await resolveVoice(db, ''))!.shuffle).toBe(true);
    expect(await resolveVoice(db, 'zzz')).toBeNull();
    // Misheard: no search hit, but it sounds like "Second".
    expect((await resolveVoice(db, 'secnd'))!.tracks.map((t) => t.title)).toEqual(['Second']);
  });

  it('pages lists the way Media3 asks, keeping track ids absolute', async () => {
    const { db, a1 } = await seed();
    expect(pageOf(undefined, 10)).toBeNull();
    expect(pageOf(0, 2 ** 31 - 1)).toBeNull();
    expect(pageOf(0, 0)).toBeNull();

    const albums = await childrenOf(db, 'albums', Date.now(), pageOf(0, 1));
    expect(albums.map((a) => a.title)).toEqual(['Alpha']);
    expect((await childrenOf(db, 'albums', Date.now(), pageOf(1, 1))).map((a) => a.title)).toEqual([
      'Beta',
    ]);
    expect(await childrenOf(db, 'albums', Date.now(), pageOf(2, 1))).toEqual([]);
    expect((await childrenOf(db, 'artists', Date.now(), pageOf(1, 1))).map((a) => a.title)).toEqual(
      ['Band B'],
    );

    const home = await childrenOf(db, 'home');
    const homePage = await childrenOf(db, 'home', Date.now(), pageOf(1, 2));
    expect(homePage).toEqual(home.slice(2, 4));

    const second = await childrenOf(db, `album:${a1.albumId}`, Date.now(), pageOf(1, 1));
    expect(second.map((t) => t.title)).toEqual(['Second']);
    expect((await resolvePlay(db, second[0]!.id))!.index).toBe(1);
  });
});
