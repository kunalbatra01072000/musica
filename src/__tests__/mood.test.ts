import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { resolveSiri, resolveVoice } from '../auto/tree';
import { saveAnalysis, saveMood } from '../db/repos/analysis';
import { insertTrack, setTrackGenres, upsertAlbum, upsertArtist } from '../db/repos/library';
import type { Db } from '../db/types';
import { MOOD_KEYS, type MoodScores, moodForward, parseMoodHeads } from '../ml/mood';
import { moodFromText, MOODS } from '../mood/moods';
import { collectionFromKey, collectionTracks, listMoods } from '../playlists/collections';
import { compileRules } from '../playlists/rules';
import { testDb } from './fixtures/db';

describe('mood model', () => {
  it('runs the packaged heads like the Python reference', () => {
    const bin = readFileSync(join(__dirname, '../../assets/models/mood-heads.bin'));
    const model = parseMoodHeads(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength));
    expect(model.heads).toHaveLength(MOOD_KEYS.length);
    const fx = JSON.parse(
      readFileSync(join(__dirname, 'fixtures/mood-embedding.json'), 'utf8'),
    ) as {
      emb: number[];
      expected: number[];
    };
    const out = moodForward(model, Float32Array.from(fx.emb));
    fx.expected.forEach((v, i) => expect(out[i]).toBeCloseTo(v, 4));
  });
});

describe('mood requests', () => {
  it('finds the mood in search text and voice commands', () => {
    expect(moodFromText('sad')?.id).toBe('low');
    expect(moodFromText("I'm feeling happy")?.id).toBe('happy');
    expect(moodFromText('songs to dance to')?.id).toBe('dance');
    expect(moodFromText('workout')?.id).toBe('energy');
    expect(moodFromText('Feeling low')?.id).toBe('low');
    expect(moodFromText('Adele')).toBeNull();
    // Voice commands need the whole request to be about the mood.
    expect(moodFromText('play some sad songs', true)?.id).toBe('low');
    expect(moodFromText('something chill', true)?.id).toBe('chill');
    expect(moodFromText('blue monday', true)).toBeNull();
    expect(moodFromText('blue monday')?.id).toBe('low');
  });
});

const mood = (m: Partial<MoodScores>): MoodScores => ({
  happy: 0.1,
  sad: 0.1,
  relaxed: 0.5,
  aggressive: 0.1,
  party: 0.1,
  dance: 0.1,
  acoustic: 0.1,
  ...m,
});

async function addSong(db: Db, title: string, scores: MoodScores | null, genres: string[] = []) {
  const artistId = await upsertArtist(db, 'Mia');
  const al = await upsertAlbum(db, { title: 'Moods', albumArtist: 'Mia', addedAt: 1 });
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
    addedAt: 1,
    originalTags: {
      title,
      artist: 'Mia',
      album: 'Moods',
      albumArtist: 'Mia',
      genres,
      trackNo: null,
      discNo: null,
      year: null,
      composer: null,
    },
  });
  if (genres.length) await setTrackGenres(db, id, genres);
  if (scores) await saveAnalysis(db, id, { embedding: null, styles: [], mood: scores });
  return id;
}

async function library() {
  const db = await testDb();
  await addSong(db, 'Tears', mood({ sad: 0.95, relaxed: 0.9, acoustic: 0.9 }));
  await addSong(db, 'Rainy Day', mood({ sad: 0.8, relaxed: 0.8 }));
  await addSong(db, 'Floor Filler', mood({ happy: 0.5, party: 0.95, dance: 0.98, relaxed: 0.2 }));
  await addSong(db, 'Sunshine', mood({ happy: 0.9, dance: 0.8, party: 0.5, sad: 0.05 }));
  await addSong(db, 'Smash', mood({ aggressive: 0.9, party: 0.9, dance: 0.9, relaxed: 0.1 }));
  await addSong(db, 'Lullaby', mood({ relaxed: 0.98, sad: 0.2 }));
  // Not analysed yet: matched by genre.
  await addSong(db, 'Club Track', null, ['Deep House']);
  await addSong(db, 'Old Ballad', null, ['Ballad']);
  // Mood model failed: genre fallback too.
  const failed = await addSong(db, 'Mystery', null, ['Acoustic']);
  await saveMood(db, failed, null);
  return db;
}

const titles = async (db: Db, key: string) =>
  (await collectionTracks(db, collectionFromKey(key)!)).map((t) => t.title).sort();

describe('mood mixes', () => {
  it('picks the best fitting songs for each mood, by genre until a song is analysed', async () => {
    const db = await library();
    // Calm, unhappy songs count as "Feeling low" too; sad ones can also be Chill.
    expect(await titles(db, 'mood-low')).toEqual([
      'Lullaby',
      'Mystery',
      'Old Ballad',
      'Rainy Day',
      'Tears',
    ]);
    expect(await titles(db, 'mood-dance')).toEqual([
      'Club Track',
      'Floor Filler',
      'Smash',
      'Sunshine',
    ]);
    expect(await titles(db, 'mood-energy')).toEqual(['Floor Filler', 'Smash']);
    expect(await titles(db, 'mood-happy')).toEqual(['Floor Filler', 'Smash', 'Sunshine']);
    expect(await titles(db, 'mood-chill')).toEqual(['Lullaby', 'Mystery', 'Rainy Day', 'Tears']);

    const moods = await listMoods(db);
    expect(moods.map((m) => m.key)).toEqual([
      'mood-low',
      'mood-chill',
      'mood-happy',
      'mood-dance',
      'mood-energy',
    ]);
    expect(moods[0]!.count).toBe(5);
    // Best fit first; songs matched by genre come after strong matches.
    const low = await collectionTracks(db, collectionFromKey('mood-low')!);
    expect(low.slice(0, 3).map((t) => t.title)).toEqual(['Tears', 'Rainy Day', 'Lullaby']);
  });

  it('works as a smart playlist rule', async () => {
    const db = await library();
    const c = compileRules({
      root: { match: 'all', rules: [{ field: 'mood', op: 'isNot', value: 'dance' }] },
    });
    const rows = await db.all<{ title: string }>(
      `SELECT t.title FROM tracks t WHERE ${c.where} ORDER BY t.title`,
      c.params,
    );
    expect(rows.map((r) => r.title)).toEqual([
      'Lullaby',
      'Mystery',
      'Old Ballad',
      'Rainy Day',
      'Tears',
    ]);
    expect(() =>
      compileRules({
        root: { match: 'all', rules: [{ field: 'mood', op: 'is', value: 'angsty' }] },
      }),
    ).toThrow();
  });

  it('plays a mood for voice requests and Siri, but exact names win', async () => {
    const db = await library();
    const sad = await resolveVoice(db, 'play some sad songs');
    expect(sad).toMatchObject({ context: 'Feeling low', shuffle: true });
    expect(sad!.tracks.map((t) => t.title).sort()).toEqual([
      'Lullaby',
      'Mystery',
      'Old Ballad',
      'Rainy Day',
      'Tears',
    ]);
    const named = (await resolveVoice(db, 'sunshine'))!;
    expect(named.tracks[named.index]!.title).toBe('Sunshine');
    const siri = await resolveSiri(db, { action: 'play', id: 'col:mood-dance' });
    expect(siri).toMatchObject({ context: 'Dance', shuffle: true });
    // Every mood Siri can send exists here.
    const swift = readFileSync(join(__dirname, '../../plugins/ios/MusicaSiri.swift'), 'utf8');
    const ids = [...swift.matchAll(/case [.\w, ]+: return "(\w+)"/g)].map((m) => m[1]!);
    expect(ids.sort()).toEqual(MOODS.map((m) => m.id).sort());
  });
});
