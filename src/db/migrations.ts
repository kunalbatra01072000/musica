import { linkMissingTrackArtists } from './repos/artists';
import { fillArtistsFromAlbum, splitSharedSingles, splitUnknownAlbums } from './repos/library';
import { getSetting, setSetting } from './repos/settings';
import type { Db } from './types';

/**
 * Ordered schema migrations; index + 1 == PRAGMA user_version after applying.
 * Never edit a shipped migration — append a new one.
 */
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE artists (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL UNIQUE
  );

  CREATE TABLE albums (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    album_artist_id INTEGER REFERENCES artists(id) ON DELETE SET NULL,
    year INTEGER,
    artwork_path TEXT,
    palette TEXT,
    album_key TEXT NOT NULL UNIQUE,
    original_meta TEXT NOT NULL DEFAULT '{}',
    added_at INTEGER NOT NULL
  );

  CREATE TABLE genres (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL UNIQUE
  );

  CREATE TABLE tracks (
    id INTEGER PRIMARY KEY,
    file_path TEXT NOT NULL,
    file_hash TEXT NOT NULL UNIQUE,
    original_name TEXT NOT NULL,
    format TEXT NOT NULL,
    size INTEGER NOT NULL,
    duration REAL NOT NULL DEFAULT 0,
    bitrate INTEGER,
    sample_rate INTEGER,
    title TEXT NOT NULL,
    artist_id INTEGER REFERENCES artists(id) ON DELETE SET NULL,
    album_id INTEGER REFERENCES albums(id) ON DELETE SET NULL,
    track_no INTEGER,
    disc_no INTEGER,
    year INTEGER,
    composer TEXT,
    added_at INTEGER NOT NULL,
    original_tags TEXT NOT NULL DEFAULT '{}',
    favorite INTEGER NOT NULL DEFAULT 0,
    rating INTEGER NOT NULL DEFAULT 0,
    play_count INTEGER NOT NULL DEFAULT 0,
    last_played_at INTEGER
  );
  CREATE INDEX tracks_album ON tracks(album_id, disc_no, track_no);
  CREATE INDEX tracks_artist ON tracks(artist_id);
  CREATE INDEX tracks_added ON tracks(added_at);
  CREATE INDEX tracks_played ON tracks(last_played_at);

  CREATE TABLE track_genres (
    track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    genre_id INTEGER NOT NULL REFERENCES genres(id) ON DELETE CASCADE,
    PRIMARY KEY (track_id, genre_id)
  );
  CREATE INDEX track_genres_genre ON track_genres(genre_id);

  CREATE TABLE playlists (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('manual', 'smart')),
    rules TEXT,
    artwork_path TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE playlist_tracks (
    id INTEGER PRIMARY KEY,
    playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    position REAL NOT NULL
  );
  CREATE INDEX playlist_tracks_pos ON playlist_tracks(playlist_id, position);

  CREATE TABLE play_events (
    id INTEGER PRIMARY KEY,
    track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    played_at INTEGER NOT NULL,
    completed INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX play_events_track ON play_events(track_id, played_at);

  CREATE TABLE lyrics (
    track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK (source IN ('embedded', 'lrc')),
    synced INTEGER NOT NULL DEFAULT 0,
    content TEXT NOT NULL,
    PRIMARY KEY (track_id, source)
  );

  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE VIRTUAL TABLE tracks_fts USING fts5(
    title, artist, album, genre,
    tokenize = 'unicode61 remove_diacritics 2',
    prefix = '1 2 3'
  );

  -- Keep the search index in sync with the library.
  CREATE TRIGGER tracks_ai AFTER INSERT ON tracks BEGIN
    INSERT INTO tracks_fts(rowid, title, artist, album, genre)
    SELECT NEW.id, NEW.title,
      COALESCE((SELECT name FROM artists WHERE id = NEW.artist_id), ''),
      COALESCE((SELECT title FROM albums WHERE id = NEW.album_id), ''),
      '';
  END;
  CREATE TRIGGER tracks_ad AFTER DELETE ON tracks BEGIN
    DELETE FROM tracks_fts WHERE rowid = OLD.id;
  END;
  CREATE TRIGGER tracks_au AFTER UPDATE OF title, artist_id, album_id ON tracks BEGIN
    UPDATE tracks_fts SET
      title = NEW.title,
      artist = COALESCE((SELECT name FROM artists WHERE id = NEW.artist_id), ''),
      album = COALESCE((SELECT title FROM albums WHERE id = NEW.album_id), '')
    WHERE rowid = NEW.id;
  END;
  CREATE TRIGGER artists_au AFTER UPDATE OF name ON artists BEGIN
    UPDATE tracks_fts SET artist = NEW.name
    WHERE rowid IN (SELECT id FROM tracks WHERE artist_id = NEW.id);
  END;
  CREATE TRIGGER albums_au AFTER UPDATE OF title ON albums BEGIN
    UPDATE tracks_fts SET album = NEW.title
    WHERE rowid IN (SELECT id FROM tracks WHERE album_id = NEW.id);
  END;
  CREATE TRIGGER track_genres_ai AFTER INSERT ON track_genres BEGIN
    UPDATE tracks_fts SET genre = COALESCE((
      SELECT group_concat(g.name, ' ') FROM track_genres tg JOIN genres g ON g.id = tg.genre_id
      WHERE tg.track_id = NEW.track_id), '')
    WHERE rowid = NEW.track_id;
  END;
  CREATE TRIGGER track_genres_ad AFTER DELETE ON track_genres BEGIN
    UPDATE tracks_fts SET genre = COALESCE((
      SELECT group_concat(g.name, ' ') FROM track_genres tg JOIN genres g ON g.id = tg.genre_id
      WHERE tg.track_id = OLD.track_id), '')
    WHERE rowid = OLD.track_id;
  END;
  CREATE TRIGGER genres_au AFTER UPDATE OF name ON genres BEGIN
    UPDATE tracks_fts SET genre = COALESCE((
      SELECT group_concat(g.name, ' ') FROM track_genres tg JOIN genres g ON g.id = tg.genre_id
      WHERE tg.track_id = tracks_fts.rowid), '')
    WHERE rowid IN (SELECT track_id FROM track_genres WHERE genre_id = NEW.id);
  END;
  `,
  // Per-song artwork that overrides the album's (NULL = use the album artwork).
  `
  ALTER TABLE tracks ADD COLUMN artwork_path TEXT;
  ALTER TABLE tracks ADD COLUMN palette TEXT;
  `,
  // Artist images chosen by the user (NULL = show one of the artist's album covers).
  `
  ALTER TABLE artists ADD COLUMN artwork_path TEXT;
  ALTER TABLE artists ADD COLUMN palette TEXT;
  `,
  // v2: more lyrics sources, long-form (audiobook) playback, listening time.
  `
  CREATE TABLE lyrics_v2 (
    track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    source TEXT NOT NULL CHECK (source IN ('embedded', 'lrc', 'user', 'online', 'generated')),
    synced INTEGER NOT NULL DEFAULT 0,
    content TEXT NOT NULL,
    PRIMARY KEY (track_id, source)
  );
  INSERT INTO lyrics_v2 (track_id, source, synced, content)
    SELECT track_id, source, synced, content FROM lyrics;
  DROP TABLE lyrics;
  ALTER TABLE lyrics_v2 RENAME TO lyrics;

  -- NULL = automatic (long tracks / audiobook genres), 1 = always, 0 = never.
  ALTER TABLE tracks ADD COLUMN long_form INTEGER;
  ALTER TABLE tracks ADD COLUMN resume_position REAL;

  -- Seconds actually listened during the play (NULL for plays logged before v2).
  ALTER TABLE play_events ADD COLUMN listened REAL;
  CREATE INDEX play_events_time ON play_events(played_at);
  `,
  // v2: on-device audio analysis (genre suggestions, "sounds like" radio).
  `
  CREATE TABLE track_analysis (
    track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    model TEXT NOT NULL,
    analyzed_at INTEGER NOT NULL,
    -- Projected, quantised audio embedding (base64 int8); NULL when analysis failed.
    embedding TEXT,
    -- Top styles as JSON [[labelIndex, score], ...].
    styles TEXT,
    error TEXT
  );

  CREATE TABLE genre_suggestions (
    track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    score REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'dismissed')),
    PRIMARY KEY (track_id, name)
  );
  CREATE INDEX genre_suggestions_status ON genre_suggestions(status, name);
  `,
  // Songs can credit several artists ("A, B", "A feat. B"). tracks.artist_id keeps the full
  // credit for display; this lists each artist for browsing, radio and stats.
  `
  CREATE TABLE track_artists (
    track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    artist_id INTEGER NOT NULL REFERENCES artists(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (track_id, artist_id)
  );
  CREATE INDEX track_artists_artist ON track_artists(artist_id);
  `,
  // Songs the background lyrics generator has tried (so instrumentals aren't retried forever).
  `
  CREATE TABLE lyrics_attempts (
    track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    tried_at INTEGER NOT NULL,
    result TEXT NOT NULL CHECK (result IN ('found', 'none', 'error'))
  );
  `,
  // Mood probabilities from the on-device analysis (src/ml/mood.ts); NULLs when the mood model
  // couldn't run, so the track isn't retried on every pass.
  `
  CREATE TABLE track_mood (
    track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    analyzed_at INTEGER NOT NULL,
    happy REAL,
    sad REAL,
    relaxed REAL,
    aggressive REAL,
    party REAL,
    dance REAL,
    acoustic REAL
  );
  `,
  // v3 Studio: songs prepared for karaoke (separated parts, melody, word timings) and recordings.
  `
  CREATE TABLE studio_assets (
    track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    model TEXT NOT NULL,
    instrumental_path TEXT NOT NULL,
    vocals_path TEXT NOT NULL,
    -- Reference melody: JSON [[startSec, endSec, midi], ...].
    melody TEXT,
    -- Word timings: JSON [[startSec, endSec, word], ...] (NULL when the speech model wasn't there).
    words TEXT,
    size INTEGER NOT NULL DEFAULT 0,
    prepared_at INTEGER NOT NULL
  );

  CREATE TABLE recordings (
    id INTEGER PRIMARY KEY,
    track_id INTEGER REFERENCES tracks(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    -- The raw take (your voice only) and the rendered mix with the song.
    voice_path TEXT NOT NULL,
    mix_path TEXT,
    created_at INTEGER NOT NULL,
    duration REAL NOT NULL DEFAULT 0,
    song_start REAL NOT NULL DEFAULT 0,
    latency_ms REAL NOT NULL DEFAULT 0,
    -- Your timing tweak, ms (positive = voice earlier).
    nudge_ms REAL NOT NULL DEFAULT 0,
    -- JSON StudioMix (music, guide, voice, echo, reverb, key).
    mix TEXT NOT NULL,
    score INTEGER,
    -- JSON per-line scores (0..100).
    line_scores TEXT
  );
  CREATE INDEX recordings_created ON recordings(created_at);
  `,
  // 10: recordings can have their own cover.
  `ALTER TABLE recordings ADD COLUMN artwork_path TEXT;`,
  // 11: takes sung over the phone speaker have the song leaked into the voice (can't be re-mixed out).
  `ALTER TABLE recordings ADD COLUMN on_speaker INTEGER NOT NULL DEFAULT 0;`,
  // 12: remixes. Song analysis for mixing (tempo, beats, key, sections; src/remix/analyze.ts) and
  // the remixes themselves, which are ordinary songs in the library plus their plan / tracklist.
  `
  CREATE TABLE track_rhythm (
    track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    -- JSON Rhythm.
    data TEXT NOT NULL,
    analyzed_at INTEGER NOT NULL
  );

  CREATE TABLE remixes (
    id INTEGER PRIMARY KEY,
    track_id INTEGER NOT NULL UNIQUE REFERENCES tracks(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('mix', 'evolution', 'album')),
    artist_id INTEGER REFERENCES artists(id) ON DELETE SET NULL,
    album_id INTEGER REFERENCES albums(id) ON DELETE SET NULL,
    -- JSON track ids as picked (the plan has the played order).
    sources TEXT NOT NULL,
    keep_order INTEGER NOT NULL DEFAULT 0,
    -- JSON RemixPlan (clips, chapters...).
    plan TEXT NOT NULL,
    seed INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX remixes_artist ON remixes(artist_id);
  CREATE INDEX remixes_album ON remixes(album_id);
  `,
  // Online enrichment (src/online/enrich.ts): what free services know about a song (ReccoBeats
  // audio features, MusicBrainz / iTunes genres). One row per song looked up; status 'none' when
  // nothing matched, 'error' when a service failed (retried later). Moods from it are stored in
  // track_mood with source 'online', which on-device analysis doesn't overwrite.
  `
  CREATE TABLE track_online (
    track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    looked_up_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('found', 'none', 'error')),
    recco_id TEXT,
    isrc TEXT,
    popularity INTEGER,
    energy REAL,
    danceability REAL,
    valence REAL,
    acousticness REAL,
    instrumentalness REAL,
    speechiness REAL,
    liveness REAL,
    loudness REAL,
    tempo REAL,
    musical_key INTEGER,
    mode INTEGER,
    -- Genres found online (JSON array) and where from: 'musicbrainz' or 'itunes'.
    genres TEXT,
    genre_source TEXT
  );
  ALTER TABLE track_mood ADD COLUMN source TEXT NOT NULL DEFAULT 'device';
  `,
  // Vocal layering: a recording sung over another one. Its backing is the earlier recording mixed
  // over the whole song (music + that voice, and the guide singer when the key was changed); the
  // new voice is mixed onto it over both takes' stretch [mix_start, mix_end] (song seconds).
  `
  ALTER TABLE recordings ADD COLUMN base_id INTEGER REFERENCES recordings(id) ON DELETE SET NULL;
  ALTER TABLE recordings ADD COLUMN backing_path TEXT;
  ALTER TABLE recordings ADD COLUMN layers INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE recordings ADD COLUMN guide_baked INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE recordings ADD COLUMN mix_start REAL;
  ALTER TABLE recordings ADD COLUMN mix_end REAL;
  `,
  // Songs whose lyrics were looked up online (LRCLIB), so misses aren't asked for again and again.
  `
  CREATE TABLE lyrics_online (
    track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    tried_at INTEGER NOT NULL,
    result TEXT NOT NULL CHECK (result IN ('found', 'none', 'error'))
  );
  `,
  // Singles: 1 = a song released on its own (or imported without an album), 0 = an album,
  // NULL = decided from the title and songs (releaseTypeSql).
  `ALTER TABLE albums ADD COLUMN single_pref INTEGER;`,
  // Pinned to the top of the Library's album and artist lists (when pinned, epoch ms).
  `
  ALTER TABLE albums ADD COLUMN pinned_at INTEGER;
  ALTER TABLE artists ADD COLUMN pinned_at INTEGER;
  `,
  // An artist's albums (artist pages, album-artist joins).
  `CREATE INDEX albums_artist ON albums(album_artist_id);`,
  // Your own choices from the player's genre and mood pills (or Edit info): genres_user = 1 when
  // you set the song's genres (detection and online lookups then leave them alone), mood_user the
  // mood you picked (a MoodId), which wins over the analysed and online moods.
  `
  ALTER TABLE tracks ADD COLUMN genres_user INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE tracks ADD COLUMN mood_user TEXT;
  `,
  // Smart remixes: custom mixes whose songs come from smart rules (JSON SmartRules), re-evaluated
  // by Remix again; rules_name is the smart playlist they came from (the remix's title).
  `
  ALTER TABLE remixes ADD COLUMN rules TEXT;
  ALTER TABLE remixes ADD COLUMN rules_name TEXT;
  `,
  // Volume levelling: each song's loudness (LUFS) from its ReplayGain tags or measured on the
  // phone, and its album's (from album gain tags, or the mean of its songs).
  `
  ALTER TABLE tracks ADD COLUMN loudness REAL;
  ALTER TABLE tracks ADD COLUMN album_loudness REAL;
  `,
  // A song's meaning in English (translated on the phone), as LRC: shown under its lyrics.
  `
  CREATE TABLE lyrics_meaning (
    track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  `,
  // Guitar mode (Studio): a song's chords, beat grid and suggested strumming, worked out on the
  // phone (JSON GuitarChart). Re-made when the analysis version changes.
  `
  CREATE TABLE guitar_charts (
    track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    chart TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

export async function migrate(db: Db): Promise<number> {
  await db.exec('PRAGMA foreign_keys = ON;');
  const row = await db.get<{ user_version: number }>('PRAGMA user_version');
  let version = row?.user_version ?? 0;
  if (version > SCHEMA_VERSION) {
    throw new Error(`Database is from a newer app version (${version} > ${SCHEMA_VERSION}).`);
  }
  while (version < SCHEMA_VERSION) {
    const sql = MIGRATIONS[version]!;
    await db.tx(async () => {
      await db.exec(sql);
      await db.exec(`PRAGMA user_version = ${version + 1}`);
    });
    version++;
  }
  await repair(db);
  return version;
}

/** Bump when a repair below is added or changed, so every library runs them once more. */
export const REPAIRS_VERSION = 1;
const REPAIRS_KEY = 'repairs_version';

/**
 * One-off fixes for libraries from older versions. They run once per library (also once for a
 * restored backup from before they existed), not on every launch.
 */
async function repair(db: Db): Promise<void> {
  const done = await getSetting(db, REPAIRS_KEY, 0);
  if (done >= REPAIRS_VERSION) return;
  // Fills in the per-artist links (after upgrading to schema 6).
  await linkMissingTrackArtists(db);
  // Songs without an artist take their album's artist.
  await fillArtistsFromAlbum(db);
  // Songs filed under "Unknown Album" become singles.
  await splitUnknownAlbums(db);
  // Same-titled songs without an album that ended up sharing one single get their own again.
  await splitSharedSingles(db);
  await setSetting(db, REPAIRS_KEY, REPAIRS_VERSION);
}
