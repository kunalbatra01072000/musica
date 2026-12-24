import type { TrackRow } from '../db/repos/library';
import { recordLyricsAttempt, recordOnlineLyrics, setLyrics } from '../db/repos/lyrics';
import type { Db } from '../db/types';
import { lookUpLyrics } from '../online/lyrics';
import { bumpLyricsSoon } from '../store/library';

/**
 * Looks a song's lyrics up online (LRCLIB) and saves them. Songs LRCLIB knows are instrumental
 * are marked as having no words, so the speech model doesn't try them either.
 */
export async function lyricsFromOnline(
  db: Db,
  t: Pick<TrackRow, 'id' | 'title' | 'artist' | 'album' | 'duration'>,
): Promise<'found' | 'none' | 'error'> {
  try {
    const r = await lookUpLyrics(t);
    if (r && r !== 'instrumental') {
      await setLyrics(db, t.id, 'online', r.content);
      await recordOnlineLyrics(db, t.id, 'found');
      bumpLyricsSoon();
      return 'found';
    }
    await recordOnlineLyrics(db, t.id, 'none');
    if (r === 'instrumental') await recordLyricsAttempt(db, t.id, 'none');
    return 'none';
  } catch {
    await recordOnlineLyrics(db, t.id, 'error');
    return 'error';
  }
}
