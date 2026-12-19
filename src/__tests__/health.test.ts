import { insertTrack, upsertAlbum, upsertArtist, UNKNOWN_ALBUM } from '../db/repos/library';
import type { Db } from '../db/types';
import {
  dupKey,
  type FileEnv,
  findDuplicates,
  healthScore,
  mergeDuplicates,
  missingFiles,
  orphanFiles,
  summarize,
  untaggedTracks,
} from '../health/health';
import { confident, scoreCandidate, similarity } from '../online/artwork';
import { findLyrics, type LrclibRecord, pickBest } from '../online/lrclib';
import { testDb } from './fixtures/db';

let n = 0;
async function add(
  db: Db,
  o: { title: string; artist: string; album?: string; duration?: number; format?: string; bitrate?: number },
) {
  const artistId = await upsertArtist(db, o.artist);
  const album = o.album ?? `${o.artist} LP`;
  const al = await upsertAlbum(db, { title: album, albumArtist: o.artist, addedAt: 1 });
  const i = ++n;
  const id = await insertTrack(db, {
    filePath: `music/${i}.${o.format ?? 'mp3'}`,
    fileHash: `h${i}`,
    originalName: `${o.title}.${o.format ?? 'mp3'}`,
    format: o.format ?? 'mp3',
    size: 1000,
    duration: o.duration ?? 200,
    bitrate: o.bitrate,
    title: o.title,
    artistId,
    albumId: al.id,
    addedAt: i,
    originalTags: {
      title: o.title,
      artist: o.artist,
      album,
      albumArtist: o.artist,
      genres: [],
      trackNo: null,
      discNo: null,
      year: null,
      composer: null,
    },
  });
  return { id, path: `music/${i}.${o.format ?? 'mp3'}` };
}

const env = (present: string[], disk: string[] = present): FileEnv => ({
  exists: (p) => present.includes(p),
  listMusic: () => disk.map((path) => ({ path, size: 10 })),
});

describe('library health', () => {
  it('groups duplicates by title/artist and duration, best copy first', async () => {
    const db = await testDb();
    await add(db, { title: 'Song', artist: 'Ana', bitrate: 128 });
    const flac = (await add(db, { title: 'song (feat. Bo)', artist: 'ana', format: 'flac', duration: 201 })).id;
    // Same name but a much longer live take: not a duplicate.
    await add(db, { title: 'Song', artist: 'Ana', duration: 320 });
    await add(db, { title: 'Other', artist: 'Ana' });

    const groups = await findDuplicates(db);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.tracks.map((t) => t.id)[0]).toBe(flac);
    expect(groups[0]!.tracks).toHaveLength(2);
    expect(dupKey('Hello, World!', 'X')).toBe(dupKey('hello world', 'x'));
  });

  it('merges play history, loves and playlists into the kept copy', async () => {
    const db = await testDb();
    const keep = await add(db, { title: 'Song', artist: 'Ana', format: 'flac' });
    const drop = await add(db, { title: 'Song', artist: 'Ana' });
    await db.run('UPDATE tracks SET play_count = 3, favorite = 1 WHERE id = ?', [drop.id]);
    await db.run('UPDATE tracks SET play_count = 2 WHERE id = ?', [keep.id]);
    await db.run('INSERT INTO play_events (track_id, played_at) VALUES (?, 5)', [drop.id]);
    const pl = await db.run("INSERT INTO playlists (name, type, created_at, updated_at) VALUES ('P', 'manual', 1, 1)");
    await db.run('INSERT INTO playlist_tracks (playlist_id, track_id, position) VALUES (?, ?, 1)', [
      pl.lastInsertRowId,
      drop.id,
    ]);
    await db.run("INSERT INTO lyrics (track_id, source, synced, content) VALUES (?, 'lrc', 0, 'words')", [drop.id]);
    await db.run("UPDATE tracks SET artwork_path = 'artwork/own.jpg', palette = 'p' WHERE id = ?", [drop.id]);

    expect(await mergeDuplicates(db, keep.id, [drop.id])).toEqual([drop.path]);
    expect(await db.get('SELECT artwork_path, palette FROM tracks WHERE id = ?', [keep.id])).toEqual({
      artwork_path: 'artwork/own.jpg',
      palette: 'p',
    });
    const row = await db.get<{ play_count: number; favorite: number }>(
      'SELECT play_count, favorite FROM tracks WHERE id = ?',
      [keep.id],
    );
    expect(row).toEqual({ play_count: 5, favorite: 1 });
    expect(await db.get('SELECT track_id FROM play_events')).toEqual({ track_id: keep.id });
    expect(await db.get('SELECT track_id FROM playlist_tracks')).toEqual({ track_id: keep.id });
    expect(await db.get('SELECT track_id FROM lyrics')).toEqual({ track_id: keep.id });
    expect(await db.get('SELECT COUNT(*) AS n FROM tracks')).toEqual({ n: 1 });
  });

  it('finds untagged tracks, missing and orphaned files', async () => {
    const db = await testDb();
    const a = await add(db, { title: 'Known', artist: 'Ana' });
    const b = await add(db, { title: 'Mystery', artist: 'Ana', album: UNKNOWN_ALBUM });
    expect((await untaggedTracks(db)).map((t) => t.id)).toEqual([b.id]);

    const files = env([a.path], [a.path, 'music/stray.mp3']);
    expect((await missingFiles(db, files)).map((t) => t.id)).toEqual([b.id]);
    expect((await orphanFiles(db, files)).map((f) => f.path)).toEqual(['music/stray.mp3']);

    const s = await summarize(db, files);
    expect(s).toMatchObject({ tracks: 2, tags: 1, files: 1, orphans: 1, lyrics: 2, genres: 2 });
    expect(healthScore(s)).toBeLessThan(100);
  });
});

const rec = (o: Partial<LrclibRecord>): LrclibRecord => ({
  id: 1,
  trackName: 'Song',
  artistName: 'Ana',
  albumName: null,
  duration: 200,
  instrumental: false,
  plainLyrics: 'la la',
  syncedLyrics: null,
  ...o,
});

describe('online lookups', () => {
  it('prefers synced lyrics within the duration window', () => {
    const q = { title: 'Song', artist: 'Ana', duration: 201 };
    const best = pickBest(
      [
        rec({ id: 1 }),
        rec({ id: 2, syncedLyrics: '[00:01.00]la', duration: 203 }),
        rec({ id: 3, syncedLyrics: '[00:01.00]la', duration: 260 }),
        rec({ id: 4, artistName: 'Someone else', syncedLyrics: '[00:01.00]x' }),
      ],
      q,
    );
    expect(best?.id).toBe(2);
    expect(pickBest([rec({ duration: 300 })], q)).toBeNull();
  });

  it('falls back from the exact lookup to search', async () => {
    const calls: string[] = [];
    const fake = (async (url: string) => {
      calls.push(url);
      if (url.includes('/api/get')) return { ok: false, status: 404, json: async () => null };
      return {
        ok: true,
        status: 200,
        json: async () => [rec({ syncedLyrics: '[00:02.00]hello' })],
      };
    }) as unknown as typeof fetch;
    const found = await findLyrics({ title: 'Song', artist: 'Ana', duration: 200 }, fake);
    expect(found).toEqual({ content: '[00:02.00]hello', synced: true, instrumental: false });
    expect(calls[0]).toContain('track_name=Song');
    expect(calls[1]).toContain('/api/search');
  });

  it('scores artwork candidates', () => {
    expect(similarity('Abbey Road (Remastered)', 'abbey road')).toBe(1);
    const q = { title: 'Abbey Road', artist: 'The Beatles' };
    expect(confident({ score: scoreCandidate(q, 'Abbey Road', 'The Beatles') } as never)).toBe(true);
    expect(scoreCandidate(q, 'Let It Be', 'The Beatles')).toBeLessThan(0.5);
  });
});
