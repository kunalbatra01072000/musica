import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  childrenOf,
  itemFor,
  parseId,
  resolvePlay,
  resolveSiri,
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
  });

  it('resolves Siri commands', async () => {
    const { db, a2, b1 } = await seed();
    // A song plays within its album, starting at that song.
    const song = await resolveSiri(db, { action: 'play', id: `song:${a2.id}` });
    expect(song).toMatchObject({ context: 'Alpha', index: 1, shuffle: false });
    expect(song!.tracks.map((t) => t.title)).toEqual(['First', 'Second']);
    expect((await resolveSiri(db, { action: 'play', id: `album:${b1.albumId}` }))!.context).toBe('Beta');
    expect((await resolveSiri(db, { action: 'play', id: 'shuffle' }))!.shuffle).toBe(true);
    expect((await resolveSiri(db, { action: 'search', query: 'ocean' }))!.tracks[0]!.title).toBe(
      'Ocean | Waves',
    );
    expect(await resolveSiri(db, { action: 'play', id: 'song:999' })).toBeNull();
  });

  it("lists what Siri can play with the Swift side's SQL", async () => {
    const { db, a1 } = await seed();
    await createPlaylist(db, 'Road Trip', 'manual');
    const swift = readFileSync(join(__dirname, '../../plugins/ios/MusicaSiri.swift'), 'utf8');
    const all = /static let all = """\r?\n([\s\S]*?)\r?\n\s*"""/.exec(swift)![1]!;
    const rows = await db.all<{ id: string; name: string; kind: string }>(
      `SELECT id, name, kind FROM (${all}) ORDER BY rank, name COLLATE NOCASE`,
    );
    expect(rows.map((r) => `${r.kind}:${r.name}`)).toEqual([
      'Playlist:Road Trip',
      'Album:Alpha',
      'Album:Beta',
      'Artist:Band A',
      'Artist:Band B',
      'Song:First',
      'Song:Ocean | Waves',
      'Song:Second',
    ]);
    // Every ID resolves to something playable.
    for (const r of rows.filter((x) => x.kind !== 'Playlist'))
      expect(await resolveSiri(db, { action: 'play', id: r.id })).not.toBeNull();
    expect(rows.find((r) => r.name === 'First')!.id).toBe(`song:${a1.id}`);

    // Names Siri learns for spoken phrases: playlists first, then the most played artists/albums.
    const spoken = /static let spoken = """\r?\n([\s\S]*?)\r?\n\s*"""/.exec(swift)![1]!;
    const said = await db.all<{ id: string; name: string; kind: string }>(spoken);
    expect(said[0]).toMatchObject({ kind: 'Playlist', name: 'Road Trip' });
    expect(said.map((r) => r.kind).sort()).toEqual(['Album', 'Album', 'Artist', 'Artist', 'Playlist']);
    for (const r of said.filter((x) => x.kind !== 'Playlist'))
      expect(await resolveSiri(db, { action: 'play', id: r.id })).not.toBeNull();
  });
});
