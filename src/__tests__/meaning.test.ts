import { alignMeaning, getMeaning, removeMeaning, setMeaning } from '../lyrics/meaning';
import { testDb } from './fixtures/db';

describe('lyrics meaning', () => {
  it('puts each translated line under the sung line it belongs to', () => {
    const lyrics = [{ time: 10 }, { time: 15 }, { time: 20 }, { time: 30 }];
    const meaning = [
      { time: 9.7, text: 'The rain drops' }, // a little early: still the first line
      { time: 12, text: 'fall softly' },
      { time: 21, text: 'Your memories in my heart' },
      { time: null, text: 'untimed' },
    ];
    expect(alignMeaning(lyrics, meaning)).toEqual([
      'The rain drops fall softly',
      null,
      'Your memories in my heart',
      null,
    ]);
    expect(alignMeaning([], meaning)).toEqual([]);
  });

  it('is stored per song, replaced on a new translation and removed with the song', async () => {
    const db = await testDb();
    const r = db.raw
      .prepare(
        `INSERT INTO tracks (file_path, file_hash, original_name, format, size, duration, title, added_at, original_tags)
         VALUES ('music/x.mp3', 'h', 'x.mp3', 'mp3', 1, 200, 'Baarish', 0, '{}')`,
      )
      .run();
    const id = Number(r.lastInsertRowid);
    expect(await getMeaning(db, id)).toBeNull();
    await setMeaning(db, id, [
      { time: 2, text: 'Raindrops' },
      { time: 8, text: 'Your memories in my heart' },
    ]);
    expect(await getMeaning(db, id)).toEqual([
      { time: 2, text: 'Raindrops' },
      { time: 8, text: 'Your memories in my heart' },
    ]);
    await setMeaning(db, id, [{ time: 3, text: 'The rain' }]);
    expect(await getMeaning(db, id)).toEqual([{ time: 3, text: 'The rain' }]);
    await removeMeaning(db, id);
    expect(await getMeaning(db, id)).toBeNull();
    await setMeaning(db, id, [{ time: 3, text: 'The rain' }]);
    db.raw.exec(`PRAGMA foreign_keys = ON; DELETE FROM tracks WHERE id = ${id}`);
    expect(db.raw.prepare('SELECT COUNT(*) AS n FROM lyrics_meaning').get()).toEqual({ n: 0 });
  });
});
