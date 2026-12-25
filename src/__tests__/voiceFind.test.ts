import type { Db } from '../db/types';

let mockDb: Db;

jest.mock('expo-audio', () => ({
  createAudioPlaylist: jest.fn(),
  createAudioPlayer: jest.fn(),
  setAudioModeAsync: async () => undefined,
  requestNotificationPermissionsAsync: async () => undefined,
}));
jest.mock('expo-asset', () => ({
  Asset: { fromModule: () => ({ downloadAsync: async () => undefined, localUri: null }) },
}));
jest.mock('../db/client', () => ({ openDb: async () => mockDb }));

/* eslint-disable import/first */
import { insertTrack, upsertAlbum, upsertArtist } from '../db/repos/library';
import { bumpLibrary } from '../store/library';
import { usePlayer } from '../player/store';
import { resetAliasCache } from '../voice/aliases';
import { describe as describeEntity, type Outcome, pickEntity, resolveTarget } from '../voice/find';
import { testDb } from './fixtures/db';
/* eslint-enable import/first */

async function addSong(db: Db, title: string, artist: string, album: string, year: number) {
  const artistId = await upsertArtist(db, artist);
  const al = await upsertAlbum(db, { title: album, albumArtist: artist, year, addedAt: 1 });
  return insertTrack(db, {
    filePath: `music/${title}-${artist}.mp3`,
    fileHash: `${title}-${artist}`,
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
      genres: [],
      trackNo: null,
      discNo: null,
      year,
      composer: null,
    },
  });
}

const noop = () => {};

describe('voice: which one, learned names and "this"', () => {
  beforeEach(async () => {
    mockDb = await testDb();
    resetAliasCache();
    bumpLibrary();
  });

  it('tells same-named songs apart by album and year, then learns the pick', async () => {
    const a = await addSong(mockDb, 'Solo', 'Clean Bandit', 'What Is Love?', 2018);
    await addSong(mockDb, 'Solo', 'Frank Ocean', 'Blonde', 2016);
    const played: number[] = [];
    const then = async (e: { id: number }): Promise<Outcome> => {
      played.push(e.id);
      return { kind: 'done', result: { title: 'ok', icon: 'play' } };
    };
    const first = await pickEntity({ query: 'solo', kinds: ['song'] }, then, noop);
    expect(first.kind).toBe('choose');
    if (first.kind !== 'choose') return;
    expect(first.options.map((o) => o.subtitle).sort()).toEqual([
      'Clean Bandit · What Is Love? · 2018',
      'Frank Ocean · Blonde · 2016',
    ]);
    const clean = first.options.find((o) => o.subtitle?.startsWith('Clean Bandit'))!;
    await clean.run();
    expect(played).toEqual([a]);
    // Learned: "solo" now plays that one straight away.
    await new Promise((r) => setTimeout(r, 0));
    const again = await pickEntity({ query: 'solo', kinds: ['song'] }, then, noop);
    expect(again.kind).toBe('done');
    expect(played).toEqual([a, a]);
  });

  it('describes albums with their year', () => {
    expect(describeEntity({ kind: 'album', artist: 'Ed Sheeran', year: 2017 })).toBe(
      'Album · Ed Sheeran · 2017',
    );
  });

  it('resolves "this", "this album" and "this artist" from the playing song', async () => {
    const id = await addSong(mockDb, 'Perfect', 'Ed Sheeran', 'Divide', 2017);
    await addSong(mockDb, 'Shape of You', 'Ed Sheeran', 'Divide', 2017);
    const [now] = await mockDb.all<{ id: number; albumId: number; artistId: number }>(
      'SELECT id, album_id AS albumId, artist_id AS artistId FROM tracks WHERE id = ?',
      [id],
    );
    usePlayer.setState({
      queue: [{ ...now, title: 'Perfect', album: 'Divide', artist: 'Ed Sheeran' } as never],
      index: 0,
    });
    const seen: string[] = [];
    const then = async (t: {
      name: string;
      tracks: unknown[];
      entity: { kind: string } | null;
    }) => {
      seen.push(`${t.entity?.kind}:${t.name}:${t.tracks.length}`);
      return { kind: 'done', result: { title: 'ok', icon: 'play' } } as Outcome;
    };
    await resolveTarget({ this: 'song' }, then, noop);
    await resolveTarget({ this: 'album' }, then, noop);
    await resolveTarget({ this: 'artist' }, then, noop);
    expect(seen).toEqual(['song:Perfect:1', 'album:Divide:2', 'artist:Ed Sheeran:2']);
    usePlayer.setState({ queue: [], index: 0 });
    expect((await resolveTarget({ this: 'song' }, then, noop)).kind).toBe('error');
  });
});
