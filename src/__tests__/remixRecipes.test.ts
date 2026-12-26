import { insertTrack, upsertAlbum, upsertArtist } from '../db/repos/library';
import { addRemix, decadeSongs, listRemixTracks, remixDecades } from '../db/repos/remix';
import type { Db } from '../db/types';
import type { Rhythm } from '../remix/analyze';
import { parseRecipe, remixLabel } from '../remix/labels';
import { planRemix, type RemixSong } from '../remix/plan';
import { testDb } from './fixtures/db';

/** A steady song: `nBars` bars at `bpm`, an 8-bar chorus at `chorus` (and again 16 bars on). */
function song(
  id: number,
  bpm: number,
  key: number,
  opts: Partial<RemixSong> = {},
  chorus = 16,
  nBars = 64,
): RemixSong {
  const beat = 60 / bpm;
  const beats = Array.from({ length: nBars * 4 }, (_, i) => 1 + i * beat);
  const bars = beats.filter((_, i) => i % 4 === 0);
  const isChorus = (b: number) => b === chorus || b === chorus + 24;
  const energy = bars.map((_, b) => (isChorus(b - (b % 8)) ? 0.95 : 0.5));
  const segs: Rhythm['segments'] = [];
  for (let b = 0; b < nBars; b += 8)
    segs.push({
      start: b,
      end: b + 8,
      label: b === 0 ? 'intro' : isChorus(b) ? 'chorus' : b === chorus - 8 ? 'build' : 'verse',
      energy: isChorus(b) ? 0.95 : b === 0 ? 0.3 : 0.5,
      repeat: isChorus(b) ? 1 : 0.3,
      hook: isChorus(b) ? 0.95 : b === 0 ? 0.1 : 0.4,
    });
  return {
    id,
    title: `Song ${id}`,
    artist: 'A',
    path: `music/${id}.mp3`,
    rhythm: {
      version: 1,
      duration: 1 + nBars * 4 * beat + 4,
      bpm,
      steady: true,
      beats,
      bars,
      key,
      minor: false,
      keyConfidence: 0.8,
      loudness: -10,
      energy,
      segments: segs,
    },
    plays: 0,
    favorite: false,
    ...opts,
  };
}

const tags = {
  title: 't',
  artist: 'a',
  album: 'a',
  albumArtist: 'a',
  genres: [],
  trackNo: null,
  discNo: null,
  year: null,
  composer: null,
};

let n = 0;
async function addSong(
  db: Db,
  title: string,
  {
    year,
    plays = 0,
    duration = 200,
    artist = 'Ana',
  }: { year?: number; plays?: number; duration?: number; artist?: string },
): Promise<number> {
  n++;
  const id = await insertTrack(db, {
    filePath: `music/${n}.mp3`,
    fileHash: `h${n}`,
    originalName: `${n}.mp3`,
    format: 'mp3',
    size: 1,
    duration,
    title,
    artistId: await upsertArtist(db, artist),
    albumId: (await upsertAlbum(db, { title: `LP ${n}`, albumArtist: artist, addedAt: 0 })).id,
    year,
    addedAt: 0,
    originalTags: tags,
  });
  await db.run('UPDATE tracks SET play_count = ? WHERE id = ?', [plays, id]);
  return id;
}

describe('medleys', () => {
  const songs = [song(1, 124, 0), song(2, 122, 7), song(3, 126, 2), song(4, 120, 9)];

  it('plays just each song’s hook, hook to hook, and keeps the recipe', () => {
    const plan = planRemix(songs, {
      seed: 4,
      keepOrder: true,
      kind: 'mix',
      recipe: { mode: 'medley' },
    });
    const full = planRemix(songs, { seed: 4, keepOrder: true, kind: 'mix' });
    expect(plan.recipe).toEqual({ mode: 'medley' });
    expect(full.recipe).toBeUndefined();
    expect(plan.duration).toBeLessThan(full.duration * 0.7);
    for (const c of plan.clips.filter((x) => x.part === 'mix')) {
      const r = songs[c.song]!.rhythm;
      // Starts at (or just before, for a blend) the hook, and plays at most 16 bars plus overlaps.
      expect(c.from).toBeGreaterThanOrEqual(r.bars[16 - 4]! - 0.01);
      expect(c.to - c.from).toBeLessThanOrEqual(24 * (240 / r.bpm) + 1);
    }
    expect(
      plan.chapters.every(
        (c) => c.transition === 'start' || c.transition === 'echo' || c.transition === 'blend',
      ),
    ).toBe(true);
    // Echo cuts land with an impact.
    const echoes = plan.chapters.filter((c) => c.transition === 'echo').length;
    expect(plan.fx.filter((f) => f.type === 'impact').length).toBeGreaterThanOrEqual(echoes);
  });

  it('labels remixes by their recipe', () => {
    expect(remixLabel('mix', { mode: 'medley' })).toBe('Medley');
    expect(remixLabel('mix', { mode: 'medley', decade: 2010 })).toBe('2010s megamix');
    expect(remixLabel('mix', null, true)).toBe('Smart remix');
    expect(remixLabel('evolution', null)).toBe('Evolution');
    expect(parseRecipe('{"mode":"medley"}')).toEqual({ mode: 'medley' });
    expect(parseRecipe('nope')).toBeNull();
  });

  it('picks a decade’s most played songs, oldest first, once each', async () => {
    const db = await testDb();
    const a = await addSong(db, 'Old Hit', { year: 2011, plays: 5 });
    const b = await addSong(db, 'Big Hit', { year: 2016, plays: 50 });
    await addSong(db, 'Big Hit', { year: 2016, plays: 40 }); // the same song again
    const c = await addSong(db, 'Mid', { year: 2013, plays: 20 });
    await addSong(db, 'Skit', { year: 2014, plays: 99, duration: 20 });
    await addSong(db, 'Nineties', { year: 1995, plays: 99 });
    await addSong(db, 'Rarely', { year: 2019, plays: 0 });
    const got = await decadeSongs(db, 2010, 3);
    expect(got.map((t) => t.id)).toEqual([a, c, b]);
    expect(got.map((t) => t.releaseYear)).toEqual([2011, 2013, 2016]);
    expect(await remixDecades(db, 1)).toEqual([
      { decade: 1990, songs: 1 },
      { decade: 2010, songs: 5 },
    ]);
  });

  it('lists remixes with their recipe', async () => {
    const db = await testDb();
    const id = await addSong(db, 'The 2010s: Megamix', {});
    await addRemix(db, {
      trackId: id,
      kind: 'mix',
      artistId: null,
      albumId: null,
      sources: [],
      keepOrder: true,
      plan: { recipe: { mode: 'medley', decade: 2010 } } as never,
      seed: 1,
      createdAt: 1,
    });
    const [r] = await listRemixTracks(db);
    expect(parseRecipe(r!.recipe)).toEqual({ mode: 'medley', decade: 2010 });
  });
});
