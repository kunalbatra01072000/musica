import { insertTrack, setTrackGenres, upsertAlbum, upsertArtist } from '../db/repos/library';
import type { Db } from '../db/types';
import {
  activity,
  firstSong,
  fmtListening,
  hasWrapped,
  karaokeStats,
  onRepeat,
  overview,
  periodRange,
  persona,
  rhythm,
  streaks,
  topArtists,
  topDecades,
  topGenres,
  topMoods,
  topTrackWhere,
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
  it('counts an artist as new only when none of their songs was played before', async () => {
    const db = await testDb();
    const old = await addTrack(db, 'Old', 'Ben', 'Rock');
    const fresh = await addTrack(db, 'Fresh', 'Ben', 'Rock');
    const other = await addTrack(db, 'Other', 'Cy', 'Pop');
    await play(db, old, at(2026, 2, 10), 100);
    await play(db, fresh, at(2026, 3, 5), 100);
    await play(db, other, at(2026, 3, 6), 100);
    await play(db, other, at(2026, 4, 1), 100);
    const o = await overview(db, periodRange('2026-03')!);
    expect(o.newTracks).toBe(2);
    expect(o.newArtists).toBe(1);
  });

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

  it('adds moods, eras, a song on repeat and the first song', async () => {
    const db = await testDb();
    const calm = await addTrack(db, 'Calm', 'Ana', 'Pop');
    const loud = await addTrack(db, 'Loud', 'Ben', 'Rock');
    await db.run('UPDATE tracks SET year = ? WHERE id = ?', [1994, calm]);
    await db.run('UPDATE tracks SET year = ? WHERE id = ?', [2012, loud]);
    const mood = (id: number, v: Record<string, number>) =>
      db.run(
        `INSERT INTO track_mood (track_id, analyzed_at, happy, sad, relaxed, aggressive, party, dance, acoustic)
         VALUES (?, 1, ?, ?, ?, ?, ?, ?, 0.5)`,
        [id, v.happy!, v.sad!, v.relaxed!, v.aggressive!, v.party!, v.dance!],
      );
    await mood(calm, {
      happy: 0.1,
      sad: 0.05,
      relaxed: 0.95,
      aggressive: 0.05,
      party: 0.05,
      dance: 0.1,
    });
    await mood(loud, {
      happy: 0.1,
      sad: 0.1,
      relaxed: 0.1,
      aggressive: 0.9,
      party: 0.9,
      dance: 0.1,
    });
    await play(db, loud, at(2026, 4, 1, 8), 100);
    for (const h of [9, 10, 11]) await play(db, calm, at(2026, 4, 2, h), 100);

    const r = periodRange('2026-04')!;
    const moods = await topMoods(db, r);
    expect(moods.find((m) => m.mood.id === 'chill')?.seconds).toBe(300);
    expect(moods.find((m) => m.mood.id === 'energy')?.seconds).toBe(100);
    expect(moods[0]!.share).toBeGreaterThan(moods.at(-1)!.share);

    expect((await topDecades(db, r)).map((d) => [d.decade, d.seconds])).toEqual([
      [1990, 300],
      [2010, 100],
    ]);
    expect(await onRepeat(db, r)).toMatchObject({ title: 'Calm', plays: 3, day: '2026-04-02' });
    expect((await firstSong(db, r))?.title).toBe('Loud');
    // The soundtrack picks your most played song matching a story (here: the 2010s).
    expect((await topTrackWhere(db, r, 't.year >= ? AND t.year < ?', [2010, 2020]))?.title).toBe(
      'Loud',
    );
    expect((await topTrackWhere(db, r, '1 = 1'))?.title).toBe('Calm');
    expect(await topTrackWhere(db, r, 't.year < ?', [1900])).toBeNull();
  });

  it('summarises karaoke takes', async () => {
    const db = await testDb();
    const a = await addTrack(db, 'Alpha', 'Ana', 'Pop');
    const take = (
      createdAt: number,
      score: number | null,
      duration = 60,
      trackId: number | null = a,
    ) =>
      db.run(
        `INSERT INTO recordings (track_id, title, voice_path, mix_path, created_at, duration, mix, score)
         VALUES (?, 'Alpha', 'v.m4a', 'm.m4a', ?, ?, '{}', ?)`,
        [trackId, createdAt, duration, score],
      );
    await take(at(2026, 6, 1), 70);
    await take(at(2026, 6, 2), 92, 90);
    await take(at(2026, 6, 3), null);
    await take(at(2025, 6, 3), 99);
    const r = periodRange('2026')!;
    expect(await karaokeStats(db, r)).toMatchObject({
      takes: 3,
      seconds: 210,
      songs: 1,
      averageScore: 81,
      best: { title: 'Alpha', score: 92 },
      mostSung: { trackId: a, takes: 3 },
    });
    // A few takes are enough for a Wrapped story, even without much listening.
    expect(await hasWrapped(db, r)).toBe(true);
    expect(await hasWrapped(db, periodRange('2024')!)).toBe(false);
  });

  it('formats listening time', () => {
    expect(fmtListening(59 * 60)).toBe('59 min');
    expect(fmtListening(40)).toBe('40 s');
    expect(fmtListening(3 * 3600 + 5 * 60)).toBe('3 h 5 min');
    expect(fmtListening(150 * 3600)).toBe('150 h');
  });
});
