import {
  acceptSuggestion,
  addSuggestions,
  analysisProgress,
  autoApplyGenres,
  countPendingSuggestions,
  dismissSuggestion,
  loadCandidates,
  pendingSuggestions,
  clearDetectedGenres,
  redetectGenres,
  saveAnalysis,
  saveMood,
  unanalyzedIds,
} from '../db/repos/analysis';
import {
  insertTrack,
  LONG_FORM_SECONDS,
  resetTracks,
  setTrackGenres,
  trackGenres,
  updateTracks,
  upsertAlbum,
  upsertArtist,
} from '../db/repos/library';
import { addGenresIfMissing } from '../db/repos/online';
import {
  awaitingAutoLyrics,
  lyricsProgress,
  nextLyricsCandidate,
  nextOnlineLyricsCandidate,
  recordLyricsAttempt,
  recordOnlineLyrics,
  setLyrics,
} from '../db/repos/lyrics';
import type { Db } from '../db/types';
import { centroid, decode, encode, normalize, project, similarity } from '../ml/embedding';
import { mainGenres, splitLabel, suggestGenres, topStyles } from '../ml/genres';
import { DISCOGS_LABELS } from '../ml/labels';
import { dropPromptEcho, HINGLISH_PROMPT, pickLanguage, segmentsToLines } from '../lyrics/generate';
import { hzToMel, melFilterbank, melSpectrogram, melToHz, N_MELS, PATCH, patches, SR } from '../ml/mel';
import { type Candidate, radioOrder, smartShuffle } from '../radio/radio';
import { testDb } from './fixtures/db';

const tone = (hz: number, seconds: number) =>
  Float32Array.from({ length: Math.round(SR * seconds) }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / SR));

describe('mel spectrogram', () => {
  it('uses the Slaney mel scale and unit-area filters', () => {
    expect(hzToMel(1000)).toBeCloseTo(15);
    expect(melToHz(hzToMel(4321))).toBeCloseTo(4321);
    const bank = melFilterbank();
    expect(bank).toHaveLength(N_MELS);
    expect(bank.every((b) => b.weights.length > 0)).toBe(true);
  });

  it('puts a pure tone in the matching band and cuts 128-frame patches', () => {
    const mel = melSpectrogram(tone(1000, 3));
    expect(mel.frames).toBe(Math.floor((3 * SR) / 256) + 1);
    const mid = Math.floor(mel.frames / 2) * N_MELS;
    const row = Array.from(mel.data.subarray(mid, mid + N_MELS));
    const peak = row.indexOf(Math.max(...row));
    // Band centres are evenly spaced in mel between 0 and mel(8 kHz).
    const centre = melToHz(((peak + 1) * hzToMel(SR / 2)) / (N_MELS + 1));
    expect(Math.abs(centre - 1000)).toBeLessThan(120);
    expect(Math.min(...row)).toBeGreaterThanOrEqual(0);
    const p = patches(mel);
    expect(p[0]).toHaveLength(PATCH * N_MELS);
    expect(p).toHaveLength(Math.floor((mel.frames - PATCH) / 62) + 1);
  });
});

describe('embeddings', () => {
  it('projects, quantises and keeps similarity', () => {
    const a = Float32Array.from({ length: 1280 }, (_, i) => Math.sin(i));
    const b = Float32Array.from({ length: 1280 }, (_, i) => Math.sin(i) + 0.05 * Math.cos(i * 7));
    const c = Float32Array.from({ length: 1280 }, (_, i) => Math.cos(i * 3.3));
    const [ea, eb, ec] = [a, b, c].map((v) => decode(encode(project(v))));
    expect(ea).toHaveLength(128);
    expect(similarity(ea!, ea!)).toBeGreaterThan(0.98);
    expect(similarity(ea!, eb!)).toBeGreaterThan(similarity(ea!, ec!));
    expect(similarity(centroid([ea!, ea!])!, ea!)).toBeGreaterThan(0.98);
    expect(normalize(Float32Array.of(3, 4))).toEqual(Float32Array.of(0.6, 0.8));
  });
});

const vec = (x: number, y: number) => decode(encode(normalize(Float32Array.of(x, y))));
const cand = (id: number, artistId: number, v: Int8Array | null, genres: string[] = []): Candidate => ({
  id,
  artistId,
  artistIds: [artistId],
  albumId: null,
  year: null,
  genres,
  vec: v,
});

describe('radio', () => {
  const rng = () => 0;

  it('ranks by sound, spaces out artists and skips the seed', () => {
    const seed = { vec: vec(1, 0), artistIds: new Set([1]), genres: new Set<string>(), year: null, ids: new Set([1]) };
    const pool = [
      cand(1, 1, vec(1, 0)),
      cand(2, 2, vec(1, 0.05)),
      cand(3, 2, vec(1, 0.1)),
      cand(4, 3, vec(0.9, 0.3)),
      cand(5, 4, vec(-1, 0)),
    ];
    const order = radioOrder(seed, pool, { limit: 3, rng: () => 0.99 });
    expect(order).not.toContain(1);
    expect(order).not.toContain(5);
    // 2 and 3 share an artist, so 4 goes between them.
    expect(order).toEqual([2, 4, 3]);
  });

  it('falls back to tags without embeddings', () => {
    const seed = { vec: null, artistIds: new Set<number>(), genres: new Set(['rock']), year: null, ids: new Set<number>() };
    const order = radioOrder(seed, [cand(1, 1, null, ['pop']), cand(2, 2, null, ['rock'])], { rng });
    expect(order).toEqual([2]);
  });

  it('plays the rest of the library when nothing matches', () => {
    const seed = { vec: null, artistIds: new Set<number>(), genres: new Set<string>(), year: null, ids: new Set([1]) };
    const order = radioOrder(seed, [cand(1, 1, null), cand(2, 2, null), cand(3, 3, null)], { rng });
    expect(order.sort()).toEqual([2, 3]);
  });

  it("an artist's radio can play that artist back to back", () => {
    const seed = { vec: vec(1, 0), artistIds: new Set([7]), genres: new Set<string>(), year: null, ids: new Set([1]) };
    const pool = [1, 2, 3, 4, 5, 6, 7].map((i) => cand(i, 7, vec(1, i / 10)));
    expect(radioOrder(seed, pool, { rng, limit: 10 })).toHaveLength(4);
    expect(radioOrder(seed, pool, { rng, limit: 10, spaceArtists: false }).sort()).toEqual([2, 3, 4, 5, 6, 7]);
  });

  it('smart shuffle keeps every track once and avoids back-to-back artists', () => {
    const items = [1, 2, 3, 4, 5, 6].map((i) => cand(i, i % 2, vec(1, i / 10)));
    const out = smartShuffle(items, rng);
    expect([...out].sort()).toEqual([1, 2, 3, 4, 5, 6]);
    for (let i = 1; i < out.length; i++) expect(out[i]! % 2).not.toBe(out[i - 1]! % 2);
  });
});

async function addTrack(db: Db, title: string, album: string, duration = 200) {
  const artistId = await upsertArtist(db, 'Ana');
  const al = await upsertAlbum(db, { title: album, albumArtist: 'Ana', addedAt: 1 });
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
    originalTags: { title, artist: 'Ana', album, albumArtist: 'Ana', genres: [], trackNo: null, discNo: null, year: null, composer: null },
  });
}

describe('analysis store', () => {
  it('tracks progress, loads embeddings and groups suggestions by album', async () => {
    const db = await testDb();
    const a = await addTrack(db, 'A', 'LP');
    const b = await addTrack(db, 'B', 'LP');
    await addTrack(db, 'Book', 'Audio', 3600);
    expect((await unanalyzedIds(db)).sort()).toEqual([a, b]);

    await saveAnalysis(db, a, { embedding: encode(normalize(Float32Array.of(1, 0))), styles: [[3, 0.9]] });
    // Analysed before moods existed: queued again (for its mood only).
    expect((await unanalyzedIds(db)).sort()).toEqual([a, b]);
    expect(await analysisProgress(db)).toEqual({ done: 0, failed: 0, total: 2 });
    await saveMood(db, a, null);
    expect(await unanalyzedIds(db)).toEqual([b]);
    await saveAnalysis(db, b, { embedding: null, styles: [], error: 'unreadable' }, 1000);
    expect(await unanalyzedIds(db)).toEqual([]);
    expect(await analysisProgress(db)).toEqual({ done: 1, failed: 1, total: 2 });
    // A user-started run retries earlier failures, but not ones from the same run.
    expect(await unanalyzedIds(db, 10, 2000)).toEqual([b]);
    expect(await unanalyzedIds(db, 10, 500)).toEqual([]);
    const cands = await loadCandidates(db, [a, b]);
    expect(cands.find((c) => c.id === a)?.vec).toHaveLength(2);
    expect(cands.find((c) => c.id === b)?.vec).toBeNull();

    await addSuggestions(db, a, [{ name: 'Rock', score: 0.8 }, { name: 'Indie Rock', score: 0.5 }]);
    await addSuggestions(db, b, [{ name: 'Rock', score: 0.6 }]);
    const groups = await pendingSuggestions(db);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.names[0]).toMatchObject({ name: 'Rock', tracks: 2 });
    expect(await countPendingSuggestions(db)).toBe(2);

    await acceptSuggestion(db, [a, b], 'Rock');
    expect((await trackGenres(db, b)).map((g) => g.name)).toEqual(['Rock']);
    await dismissSuggestion(db, [a], 'Indie Rock');
    expect(await pendingSuggestions(db)).toEqual([]);

    // Re-analysis keeps decisions.
    await addSuggestions(db, a, [{ name: 'Indie Rock', score: 0.7 }]);
    expect(await countPendingSuggestions(db)).toBe(0);
    await setTrackGenres(db, a, []);
  });

  it('tags songs without a genre with their main genre, steered by their album', async () => {
    const db = await testDb();
    const style = (l: string, v: number): [number, number] => [DISCOGS_LABELS.indexOf(l), v];
    const [a, b, c, d] = [
      await addTrack(db, 'A', 'LP'),
      await addTrack(db, 'B', 'LP'),
      await addTrack(db, 'C', 'LP'),
      await addTrack(db, 'D', 'LP'),
    ];
    const single = await addTrack(db, 'Single', 'Other');
    const tagged = await addTrack(db, 'Tagged', 'Other');
    await setTrackGenres(db, tagged, ['Jazz']);
    // On its own A sounds like Pop, but its album is Rock: the album wins.
    await saveAnalysis(db, a!, { embedding: null, styles: [style('Pop---Ballad', 0.25)] });
    for (const id of [b, c, d]) await saveAnalysis(db, id!, { embedding: null, styles: [style('Rock---Indie Rock', 0.5)] });
    await saveAnalysis(db, single, { embedding: null, styles: [style('Pop---K-pop', 0.3), style('Pop---Ballad', 0.2)] });
    await saveAnalysis(db, tagged, { embedding: null, styles: [style('Rock---Indie Rock', 0.9)] });

    expect(await autoApplyGenres(db)).toBe(5);
    expect((await trackGenres(db, a!)).map((g) => g.name)).toEqual(['Rock']);
    expect((await trackGenres(db, single)).map((g) => g.name)).toEqual(['Pop']);
    expect((await trackGenres(db, tagged)).map((g) => g.name)).toEqual(['Jazz']);
    // Regional styles the model over-guesses aren't suggested; real styles are.
    expect((await pendingSuggestions(db, single))[0]!.names.map((n) => n.name)).toEqual(['Ballad']);
    expect(await autoApplyGenres(db)).toBe(0);
  });

  it('redoes detected genres, keeping genres from the files and dismissals', async () => {
    const db = await testDb();
    const style = (l: string, v: number): [number, number] => [DISCOGS_LABELS.indexOf(l), v];
    const t = await addTrack(db, 'T', 'LP');
    const u = await addTrack(db, 'U', 'LP');
    await db.run(`UPDATE tracks SET original_tags = json_set(original_tags, '$.genres', json('["Rock"]')) WHERE id = ?`, [t]);
    await setTrackGenres(db, t, ['Rock']);
    // Old rules accepted shaky genres.
    for (const id of [t, u]) {
      await saveAnalysis(db, id, { embedding: null, styles: [style('Rock---Alternative Rock', 0.6)] });
      await addSuggestions(db, id, [
        { name: 'Rock', score: 0.6 },
        { name: 'Alternative Rock', score: 0.6 },
        { name: 'K-pop', score: 0.2 },
      ]);
      await acceptSuggestion(db, [id], 'K-pop');
    }
    await acceptSuggestion(db, [t], 'Rock');
    await dismissSuggestion(db, [u], 'Alternative Rock');

    expect(await redetectGenres(db)).toBe(1);
    expect((await trackGenres(db, t)).map((g) => g.name)).toEqual(['Rock']);
    expect((await trackGenres(db, u)).map((g) => g.name)).toEqual(['Rock']);
    expect((await pendingSuggestions(db, t))[0]!.names.map((n) => n.name)).toEqual(['Alternative Rock']);
    // A dismissed suggestion stays dismissed.
    expect(await pendingSuggestions(db, u)).toEqual([]);
  });

  it('clears genres musica added (detected or online) for a redo, keeping tags and your own', async () => {
    const db = await testDb();
    const t = await addTrack(db, 'Tagged', 'LP');
    const u = await addTrack(db, 'Plain', 'LP');
    await db.run(`UPDATE tracks SET original_tags = json_set(original_tags, '$.genres', json('["Rock"]')) WHERE id = ?`, [t]);
    await setTrackGenres(db, t, ['Rock', 'Mine']);
    await saveAnalysis(db, t, {
      embedding: null,
      styles: [[DISCOGS_LABELS.indexOf('Rock---Alternative Rock'), 0.6]],
    });
    await addSuggestions(db, t, [{ name: 'Rock', score: 0.6 }, { name: 'K-pop', score: 0.2 }]);
    await acceptSuggestion(db, [t], 'K-pop');
    await setTrackGenres(db, u, ['Dance-Pop']);
    await db.run(
      `INSERT INTO track_online (track_id, looked_up_at, status, genres, genre_source) VALUES (?, 1, 'found', ?, 'musicbrainz')`,
      [u, JSON.stringify(['Dance-Pop'])],
    );
    await clearDetectedGenres(db);
    expect((await trackGenres(db, t)).map((g) => g.name).sort()).toEqual(['Mine', 'Rock']);
    expect(await trackGenres(db, u)).toEqual([]);
  });

  it('leaves genres you set yourself alone (redo, detection, lookups) until Reset to original', async () => {
    const db = await testDb();
    const t = await addTrack(db, 'Picked', 'LP');
    await saveAnalysis(db, t, {
      embedding: null,
      styles: [[DISCOGS_LABELS.indexOf('Rock---Alternative Rock'), 0.6]],
    });
    await addSuggestions(db, t, [{ name: 'Rock', score: 0.6 }, { name: 'Indie Rock', score: 0.3 }]);
    await acceptSuggestion(db, [t], 'Rock');
    const names = async () => (await trackGenres(db, t)).map((g) => g.name);
    const mine = async () =>
      (await db.get<{ g: number }>('SELECT genres_user AS g FROM tracks WHERE id = ?', [t]))!.g;

    // From the player: swap the detected Rock for Jazz and take the suggested Indie Rock.
    await updateTracks(db, [t], { genres: ['Jazz', 'Indie Rock'] });
    expect(await mine()).toBe(1);
    expect(
      await db.all('SELECT name, status FROM genre_suggestions WHERE track_id = ? ORDER BY name', [t]),
    ).toEqual([
      { name: 'Indie Rock', status: 'accepted' },
      { name: 'Rock', status: 'dismissed' },
    ]);
    expect(await pendingSuggestions(db, t)).toEqual([]);
    await redetectGenres(db);
    expect(await names()).toEqual(['Indie Rock', 'Jazz']);

    // Removing every genre is a choice too: nothing fills them in again.
    await updateTracks(db, [t], { genres: [] });
    expect(await autoApplyGenres(db)).toBe(0);
    expect(await addGenresIfMissing(db, t, ['Pop'])).toBe(false);
    expect(await names()).toEqual([]);

    // Reset to original: the file's (no) genres and automatic again, but the Rock you removed
    // stays dismissed.
    await resetTracks(db, [t]);
    expect(await mine()).toBe(0);
    expect(await autoApplyGenres(db)).toBe(0);
    expect(await addGenresIfMissing(db, t, ['Rock', 'Pop'])).toBe(true);
    expect(await names()).toEqual(['Pop']);
  });
});

describe('genre suggestions', () => {
  const idx = (label: string) => DISCOGS_LABELS.indexOf(label);
  const acts = (pairs: [string, number][]) => {
    const a = new Float32Array(DISCOGS_LABELS.length).fill(0.01);
    for (const [l, v] of pairs) a[idx(l)] = v;
    return a;
  };

  it('maps labels to friendly genres and styles', () => {
    expect(DISCOGS_LABELS).toHaveLength(400);
    expect(splitLabel(idx('Folk, World, & Country---Hindustani'))).toEqual({ parent: 'Folk & World', style: 'Hindustani' });
    expect(topStyles(acts([['Rock---Indie Rock', 0.9]]), 1)).toEqual([[idx('Rock---Indie Rock'), 0.9]]);
  });

  it('suggests the main genre plus strong styles, skipping weak ones and Non-Music', () => {
    const s = suggestGenres(
      acts([
        ['Rock---Indie Rock', 0.62],
        ['Rock---Alternative Rock', 0.4],
        ['Pop---Indie Pop', 0.45],
        ['Electronic---Ambient', 0.05],
        ['Non-Music---Field Recording', 0.9],
      ]),
    );
    expect(s.map((x) => x.name)).toEqual(['Rock', 'Indie Rock', 'Indie Pop']);
  });

  it('adds up styles per genre, counts crossover styles towards Pop and holds back regional ones', () => {
    // Spread over Pop styles beats one stronger Rock style.
    const spread = suggestGenres(
      acts([
        ['Pop---Ballad', 0.27],
        ['Pop---K-pop', 0.18],
        ['Pop---Bubblegum', 0.12],
        ['Rock---Pop Rock', 0.11],
        ['Electronic---House', 0.11],
      ]),
    );
    expect(spread.map((x) => x.name)).toEqual(['Pop', 'Ballad']);
    expect(mainGenres([[idx('Electronic---Synth-pop'), 0.4], [idx('Pop---Ballad'), 0.2]])[0]!.name).toBe('Pop');
    // A really strong regional style is still offered.
    expect(suggestGenres(acts([['Pop---K-pop', 0.7]])).map((x) => x.name)).toEqual(['Pop', 'K-pop']);
  });
});

describe('lyrics transcription cleanup', () => {
  it('drops music markers and runaway repeats, converts 10 ms units', () => {
    const lines = segmentsToLines([
      { text: ' [Music] ', t0: 0, t1: 500 },
      { text: 'Hello  world', t0: 512, t1: 900 },
      { text: '♪', t0: 900, t1: 1000 },
      ...Array.from({ length: 6 }, (_, i) => ({ text: 'Again', t0: 1000 + i * 100, t1: 1100 + i * 100 })),
    ]);
    expect(lines[0]).toEqual({ time: 5.12, text: 'Hello world' });
    expect(lines.filter((l) => l.text === 'Again')).toHaveLength(3);
  });

  it('strips music marks and drops annotation-only lines', () => {
    const seg = (text: string, i: number) => ({ text, t0: i * 100, t1: i * 100 + 100 });
    const noise = ['♪ ♪', '[Music]', '[MUSIC PLAYING]', '[BLANK_AUDIO]', '(music)', '(upbeat music)', '♪ [Music] ♪', ' ... '];
    expect(segmentsToLines(noise.map(seg))).toEqual([]);
    const lines = segmentsToLines(['♪ We were going way too fast ♪', '♫Chasing down the hourglass', '(Ooh) headed out'].map(seg));
    expect(lines.map((l) => l.text)).toEqual(['We were going way too fast', 'Chasing down the hourglass', '(Ooh) headed out']);
  });

  it('drops lines and word runs that only repeat the Hinglish hint', () => {
    const lines = [HINGLISH_PROMPT, '♪ Dil ki baatein, pyaar ke geet ♪', '♪ Be khayaali mein bhi tera hi khayaal aaye ♪', 'Dil ki'];
    expect(dropPromptEcho(lines.map((text) => ({ text })), HINGLISH_PROMPT).map((s) => s.text)).toEqual([
      '♪ Be khayaali mein bhi tera hi khayaal aaye ♪',
      'Dil ki',
    ]);
    const words = ['Dil', 'ki', 'baatein,', 'pyaar', 'Tera', 'hi', 'khayaal'].map((text) => ({ text }));
    expect(dropPromptEcho(words, HINGLISH_PROMPT).map((s) => s.text)).toEqual(['Tera', 'hi', 'khayaal']);
    expect(dropPromptEcho(words, '♪ ♪ ♪')).toEqual(words);
  });
});

describe('song language', () => {
  it('treats Urdu and any Hindi as a Hindi song', () => {
    expect(pickLanguage(['ur', 'en'])).toBe('hi');
    expect(pickLanguage(['en', 'hi'])).toBe('hi');
  });

  it('agrees on one language, else prefers English, else lets Whisper decide', () => {
    expect(pickLanguage(['es', 'es'])).toBe('es');
    expect(pickLanguage(['en', 'ja'])).toBe('en');
    expect(pickLanguage(['', ''])).toBe('auto');
  });
});

describe('lyrics for every song', () => {
  it('picks songs without lyrics, skips audiobooks and tried songs, retries failures on request', async () => {
    const db = await testDb();
    const a = await addTrack(db, 'A', 'LP');
    const b = await addTrack(db, 'B', 'LP');
    await addTrack(db, 'Book', 'Audio', 3600);
    await setLyrics(db, b, 'lrc', 'words');
    await db.run('UPDATE tracks SET play_count = 5 WHERE id = ?', [a]);
    expect(await nextLyricsCandidate(db, LONG_FORM_SECONDS)).toBe(a);
    expect(await lyricsProgress(db, LONG_FORM_SECONDS)).toEqual({ found: 0, none: 0, left: 1 });
    // The song playing now goes first.
    const c = await addTrack(db, 'C', 'LP');
    expect(await nextLyricsCandidate(db, LONG_FORM_SECONDS, 0, c)).toBe(c);
    expect(await awaitingAutoLyrics(db, c, LONG_FORM_SECONDS)).toBe(true);
    expect(await awaitingAutoLyrics(db, b, LONG_FORM_SECONDS)).toBe(false);
    await recordLyricsAttempt(db, c, 'found');
    expect(await awaitingAutoLyrics(db, c, LONG_FORM_SECONDS)).toBe(false);

    await recordLyricsAttempt(db, a, 'error', 1000);
    expect(await nextLyricsCandidate(db, LONG_FORM_SECONDS)).toBeNull();
    expect(await nextLyricsCandidate(db, LONG_FORM_SECONDS, 2000)).toBe(a);
    await recordLyricsAttempt(db, a, 'none', 3000);
    expect(await nextLyricsCandidate(db, LONG_FORM_SECONDS, 4000)).toBeNull();
    expect(await lyricsProgress(db, LONG_FORM_SECONDS)).toEqual({ found: 1, none: 1, left: 0 });
  });

  it('looks songs up online once, retrying misses after a month and errors after a day', async () => {
    const db = await testDb();
    const a = await addTrack(db, 'A', 'LP');
    const b = await addTrack(db, 'B', 'LP');
    const day = 86_400_000;
    const now = 100 * day;
    expect(await nextOnlineLyricsCandidate(db, LONG_FORM_SECONDS, b, now)).toBe(b);
    // Without the speech model, a song looked up online is done either way.
    await recordOnlineLyrics(db, b, 'none', now);
    expect(await awaitingAutoLyrics(db, b, LONG_FORM_SECONDS, false, now)).toBe(false);
    expect(await awaitingAutoLyrics(db, b, LONG_FORM_SECONDS, true, now)).toBe(true);
    await setLyrics(db, a, 'online', '[00:01.00]Hello');
    await recordOnlineLyrics(db, a, 'found', now);
    expect(await nextOnlineLyricsCandidate(db, LONG_FORM_SECONDS, -1, now)).toBeNull();
    expect(await lyricsProgress(db, LONG_FORM_SECONDS, false, now)).toEqual({ found: 1, none: 0, left: 0 });
    expect((await lyricsProgress(db, LONG_FORM_SECONDS, true, now)).left).toBe(1);
    expect(await nextOnlineLyricsCandidate(db, LONG_FORM_SECONDS, -1, now + 31 * day)).toBe(b);
    await recordOnlineLyrics(db, b, 'error', now);
    expect(await nextOnlineLyricsCandidate(db, LONG_FORM_SECONDS, -1, now + day / 2)).toBeNull();
    expect(await nextOnlineLyricsCandidate(db, LONG_FORM_SECONDS, -1, now + 2 * day)).toBe(b);
  });
});