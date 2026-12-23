import { saveMood } from '../db/repos/analysis';
import { insertTrack, trackGenres, upsertAlbum, upsertArtist } from '../db/repos/library';
import { addGenresIfMissing, lookupProgress, pendingLookups, saveLookup, saveOnlineMood } from '../db/repos/online';
import type { Db } from '../db/types';
import type { MoodScores } from '../ml/mood';
import { lookUpSong } from '../online/enrich';
import { type AudioFeatures, featuresToMood, genreTitle, matchScore, pickGenres } from '../online/facts';
import { type LrclibRecord, lookUpLyrics, mainArtist, pickLyrics } from '../online/lyrics';
import { testDb } from './fixtures/db';

const features = (o: Partial<AudioFeatures>): AudioFeatures => ({
  acousticness: 0.1,
  danceability: 0.5,
  energy: 0.5,
  instrumentalness: 0,
  liveness: 0.1,
  loudness: -7,
  speechiness: 0.04,
  tempo: 120,
  valence: 0.5,
  key: 0,
  mode: 1,
  ...o,
});

describe('online facts', () => {
  it('turns audio features into moods that rank songs sensibly', () => {
    const party = featuresToMood(features({ energy: 0.9, danceability: 0.85, valence: 0.85, loudness: -4 }));
    const ballad = featuresToMood(
      features({ energy: 0.2, danceability: 0.3, valence: 0.15, acousticness: 0.85, loudness: -12 }),
    );
    expect(party.happy).toBeGreaterThan(ballad.happy);
    expect(party.party).toBeGreaterThan(ballad.party);
    expect(party.dance).toBeGreaterThan(ballad.dance);
    expect(ballad.sad).toBeGreaterThan(party.sad);
    expect(ballad.relaxed).toBeGreaterThan(party.relaxed);
    expect(ballad.acoustic).toBeGreaterThan(party.acoustic);
    for (const v of Object.values(party)) expect(v).toBeGreaterThanOrEqual(0);
    for (const v of Object.values(ballad)) expect(v).toBeLessThanOrEqual(1);
  });

  it('matches the right song by title, artist and length', () => {
    const want = { title: 'Cool for the Summer', artist: 'Demi Lovato', duration: 215 };
    const t = (trackTitle: string, artist: string, durationMs: number) => ({
      id: 'x',
      trackTitle,
      artists: [{ name: artist }],
      durationMs,
      isrc: null,
    });
    expect(matchScore(want, t('Cool for the Summer', 'Demi Lovato', 214739))).toBeGreaterThan(0.9);
    // A cover, another song, a very different length.
    expect(matchScore(want, t('Cool for the Summer', 'Demi Lovato Cover Band', 214000))).toBeLessThan(
      matchScore(want, t('Cool for the Summer', 'Demi Lovato', 214739)),
    );
    expect(matchScore(want, t('Sorry Not Sorry', 'Demi Lovato', 215000))).toBe(0);
    expect(matchScore(want, t('Cool for the Summer', 'Demi Lovato', 400000))).toBe(0);
    expect(
      matchScore({ ...want, title: 'Demi Lovato - Cool for the Summer (Official Video)' }, t('Cool for the Summer', 'Demi Lovato', 214739)),
    ).toBeGreaterThan(0.9);
  });

  it('keeps the strongest genres with readable names', () => {
    expect(
      pickGenres([
        { name: 'pop', count: 4 },
        { name: 'dance-pop', count: 2 },
        { name: 'contemporary r&b', count: 1 },
      ]),
    ).toEqual(['Pop', 'Dance-Pop']);
    expect(genreTitle('r&b')).toBe('R&B');
    expect(pickGenres([])).toEqual([]);
  });
});

async function addSong(db: Db, title: string, album = 'Confident', duration = 215) {
  const artistId = await upsertArtist(db, 'Demi Lovato');
  const al = await upsertAlbum(db, { title: album, albumArtist: 'Demi Lovato', addedAt: 1 });
  return insertTrack(db, {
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
      artist: 'Demi Lovato',
      album,
      albumArtist: 'Demi Lovato',
      genres: [],
      trackNo: null,
      discNo: null,
      year: null,
      composer: null,
    },
  });
}

/** Answers like the real services, counting requests per host. */
function fakeServices(calls: Record<string, number>) {
  return (async (url: string) => {
    const host = new URL(url).host;
    calls[host] = (calls[host] ?? 0) + 1;
    const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
    if (url.includes('/track/search'))
      // Like ReccoBeats: titles only, a query with the artist in it finds nothing.
      return json({
        content: url.includes('Lovato')
          ? []
          : [
              {
                id: 'r1',
                trackTitle: 'Cool for the Summer',
                artists: [{ name: 'Demi Lovato' }],
                durationMs: 214739,
                isrc: 'USHR11536621',
                popularity: 70,
              },
            ],
      });
    if (url.includes('/audio-features')) return json(features({ energy: 0.61, danceability: 0.58, valence: 0.34 }));
    if (url.includes('/release-group/?'))
      return json({
        'release-groups': [
          { id: 'rg1', title: 'Confident', score: 100, 'first-release-date': '2015-10-16', 'artist-credit': [{ name: 'Demi Lovato' }] },
        ],
      });
    if (url.includes('/release-group/rg1'))
      return json({ genres: [{ name: 'pop', count: 3 }, { name: 'dance-pop', count: 2 }] });
    return json({});
  }) as unknown as typeof fetch;
}

describe('online enrichment', () => {
  it('finds mood, genres and the album year, asking once per album', async () => {
    const db = await testDb();
    const a = await addSong(db, 'Cool for the Summer');
    await addSong(db, 'Confident', 'Confident', 205);
    const pending = await pendingLookups(db);
    expect(pending.map((p) => p.title).sort()).toEqual(['Confident', 'Cool for the Summer']);
    const calls: Record<string, number> = {};
    const caches = { albums: new Map(), artists: new Map() };
    const fetchImpl = fakeServices(calls);
    const first = await lookUpSong(pending.find((p) => p.id === a)!, caches, fetchImpl);
    expect(first.facts.status).toBe('found');
    expect(first.facts.isrc).toBe('USHR11536621');
    expect(first.facts.features?.energy).toBe(0.61);
    expect(first.facts.genres).toEqual(['Pop', 'Dance-Pop']);
    expect(first.albumYear).toBe(2015);
    await lookUpSong(pending.find((p) => p.id !== a)!, caches, fetchImpl);
    // Search + genres for the album, once for both songs.
    expect(calls['musicbrainz.org']).toBe(2);
  }, 20_000);

  it('keeps what it found when MusicBrainz is busy, and skips it for the next songs', async () => {
    const db = await testDb();
    await addSong(db, 'Cool for the Summer');
    await addSong(db, 'Confident', 'Confident', 205);
    const pending = await pendingLookups(db);
    const calls: Record<string, number> = {};
    const real = fakeServices(calls);
    const fetchImpl = (async (url: string) => {
      if (url.includes('musicbrainz.org')) {
        calls['musicbrainz.org'] = (calls['musicbrainz.org'] ?? 0) + 1;
        return { ok: false, status: 503, json: async () => ({}) };
      }
      if (url.includes('itunes.apple.com'))
        return {
          ok: true,
          status: 200,
          json: async () => ({
            results: ['Cool for the Summer', 'Confident'].map((trackName) => ({
              trackName,
              artistName: 'Demi Lovato',
              primaryGenreName: 'Pop',
            })),
          }),
        };
      return real(url);
    }) as unknown as typeof fetch;
    const caches = { albums: new Map(), artists: new Map() };
    const first = await lookUpSong(pending[0]!, caches, fetchImpl);
    expect(first.facts.status).toBe('found');
    expect(first.facts.genres).toEqual(['Pop']);
    const asked = calls['musicbrainz.org'];
    await lookUpSong(pending[1]!, caches, fetchImpl);
    expect(calls['musicbrainz.org']).toBe(asked);
  }, 30_000);

  it('only fills genres that are missing, and online moods win over the device', async () => {
    const db = await testDb();
    const trackId = await addSong(db, 'Cool for the Summer');
    // Inside the lookup's transaction (transactions can't nest).
    expect(await db.tx(() => addGenresIfMissing(db, trackId, ['Pop']))).toBe(true);
    expect(await addGenresIfMissing(db, trackId, ['Rock'])).toBe(false);
    expect((await trackGenres(db, trackId)).map((g) => g.name)).toEqual(['Pop']);

    const m = (v: number): MoodScores => ({
      happy: v, sad: v, relaxed: v, aggressive: v, party: v, dance: v, acoustic: v,
    });
    await saveOnlineMood(db, trackId, m(0.9));
    await saveMood(db, trackId, m(0.1));
    const row = await db.get<{ happy: number; source: string }>(
      'SELECT happy, source FROM track_mood WHERE track_id = ?',
      [trackId],
    );
    expect(row).toEqual({ happy: 0.9, source: 'online' });

    await saveLookup(db, trackId, { status: 'found' });
    expect(await pendingLookups(db)).toEqual([]);
    expect(await lookupProgress(db)).toEqual({ found: 1, done: 1, total: 1 });
  });
});

describe('online lyrics (LRCLIB)', () => {
  const rec = (o: Partial<LrclibRecord>): LrclibRecord => ({
    id: 1,
    trackName: 'Heart Attack',
    artistName: 'Demi Lovato',
    duration: 211,
    plainLyrics: 'Putting my defenses up',
    syncedLyrics: null,
    ...o,
  });
  const song = { title: 'Heart Attack', artist: 'Demi Lovato', album: 'Demi', duration: 210 };

  it('picks the same song by title, main artist and length, synced first', () => {
    expect(mainArtist('Katy Perry feat. Bebe Rexha')).toBe('Katy Perry');
    expect(mainArtist('A, B & C')).toBe('A');
    const synced = rec({ id: 2, duration: 213, syncedLyrics: '[00:00.17] Putting my defenses up' });
    expect(pickLyrics([rec({}), synced], song)?.id).toBe(2);
    expect(pickLyrics([rec({ duration: 260 })], song)).toBeNull();
    expect(pickLyrics([rec({ artistName: 'Someone Else' })], song)).toBeNull();
    expect(pickLyrics([rec({ trackName: 'Heart Attack (Official Video)' })], song)?.id).toBe(1);
    expect(pickLyrics([rec({ plainLyrics: null })], song)).toBeNull();
  });

  it('asks for the exact song, then searches', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      const body = url.includes('/api/get')
        ? null
        : [rec({ syncedLyrics: '[00:00.17] Putting my defenses up' })];
      return { ok: !!body, status: body ? 200 : 404, json: async () => body } as Response;
    }) as unknown as typeof fetch;
    const found = await lookUpLyrics({ ...song, artist: 'Demi Lovato feat. X' }, fetchImpl);
    expect(found).toEqual({ content: '[00:00.17] Putting my defenses up', synced: true });
    expect(urls[0]).toContain('/api/get?track_name=Heart+Attack&artist_name=Demi+Lovato&duration=210');
    expect(urls[1]).toContain('/api/search?');
  });
});