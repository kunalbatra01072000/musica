import { insertTrack, setTrackGenres, upsertAlbum, upsertArtist } from '../db/repos/library';
import type { Db } from '../db/types';
import {
  activity,
  fmtListening,
  overview,
  periodRange,
  persona,
  rhythm,
  streaks,
  topArtists,
  topGenres,
  topTracks,
} from '../stats/stats';
import { testDb } from './fixtures/db';

/** Local-time timestamp, so bucketing matches whatever time zone the tests run in. */
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();

async function addTrack(db: Db, title: string, artist: string, genre: string, duration = 200) {
  const artistId = await upsertArtist(db, artist);
  const al = await upsertAlbum(db, { title: `${artist} LP`, albumArtist: artist, addedAt: 1 });
  const id = await insertTrack(db, {
    filePath: `music/${title}.mp3`,
    fileHash: title,
    originalName: `${title}.mp3`,
    format: 'mp3',
    size: 1,
    duration,
    title,
    artistId,
    albumId: al.id,
    addedAt: 1,
    originalTags: {
      title,
      artist,
      album: `${artist} LP`,
      albumArtist: artist,
      genres: [genre],
      trackNo: null,
      discNo: null,
      year: null,
      composer: null,
    },
  });
  await setTrackGenres(db, id, [genre]);
  return id;
}

const play = (db: Db, trackId: number, playedAt: number, listened: number | null, completed = 0) =>
  db.run('INSERT INTO play_events (track_id, played_at, completed, listened) VALUES (?, ?, ?, ?)', [
    trackId,
    playedAt,
    completed,
    listened,
  ]);

describe('listening stats', () => {
  it('summarises plays, top lists and genres for a period', async () => {
    const db = await testDb();
    const a = await addTrack(db, 'Alpha', 'Ana', 'Pop');
    const b = await addTrack(db, 'Beta', 'Ben', 'Rock');
    await play(db, a, at(2026, 3, 1), 200, 1);
    await play(db, a, at(2026, 3, 2), 100);
    await play(db, b, at(2026, 3, 2), 50);
    // Logged before v2 (no listened): a finished play counts the full track.
    await play(db, b, at(2026, 3, 3), null, 1);
    // Outside the period.
    await play(db, b, at(2025, 12, 31), 200, 1);

    const r = periodRange('2026-03')!;
    expect(r.kind).toBe('month');
    const o = await overview(db, r);
    expect(o).toMatchObject({ plays: 4, seconds: 550, tracks: 2, artists: 2, days: 3 });
    // Beta was first played in 2025, so only Alpha is new this month.
    expect(o.newTracks).toBe(1);
    expect(o.newArtists).toBe(1);

    const tracks = await topTracks(db, r, 5);
    expect(tracks.map((t) => [t.title, t.plays])).toEqual([
      ['Alpha', 2],
      ['Beta', 2],
    ]);
    expect((await topArtists(db, r))[0]).toMatchObject({ name: 'Ana', seconds: 300 });
    const genres = await topGenres(db, r);
    expect(genres.map((g) => g.name)).toEqual(['Pop', 'Rock']);
    expect(genres[0]!.share).toBeCloseTo(300 / 550);
  });

  it('fills empty buckets and builds hourly rhythm', async () => {
    const db = await testDb();
    const a = await addTrack(db, 'Alpha', 'Ana', 'Pop');
    await play(db, a, at(2026, 1, 10, 23), 60);
    await play(db, a, at(2026, 3, 5, 23), 120);
    const year = periodRange('2026')!;
    const months = await activity(db, year, 'month');
    expect(months).toHaveLength(12);
    expect(months.slice(0, 3)).toEqual([
      { key: '2026-01', seconds: 60 },
      { key: '2026-02', seconds: 0 },
      { key: '2026-03', seconds: 120 },
    ]);
    const { hours } = await rhythm(db, year);
    expect(hours[23]).toBe(180);
    expect(persona(hours)?.title).toBe('Night owl');
  });

  it('computes current and longest daily streaks', async () => {
    const db = await testDb();
    const a = await addTrack(db, 'Alpha', 'Ana', 'Pop');
    for (const d of [1, 2, 3, 4, 10, 11]) await play(db, a, at(2026, 5, d), 30);
    expect(await streaks(db, at(2026, 5, 12, 9))).toEqual({ current: 2, longest: 4 });
    expect(await streaks(db, at(2026, 5, 20))).toEqual({ current: 0, longest: 4 });
  });

  it('formats listening time', () => {
    expect(fmtListening(59 * 60)).toBe('59 min');
    expect(fmtListening(3 * 3600 + 5 * 60)).toBe('3 h 5 min');
    expect(fmtListening(150 * 3600)).toBe('150 h');
  });
});
