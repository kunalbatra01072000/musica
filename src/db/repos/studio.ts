import type { Db } from '../types';

/** A note of the reference melody: start and end (s) and MIDI pitch (fractional). */
export type MelodyNote = [number, number, number];
/** A sung word with its start and end (s). */
export type TimedWord = [number, number, string];

export interface StudioAsset {
  trackId: number;
  model: string;
  instrumentalPath: string;
  vocalsPath: string;
  melody: MelodyNote[];
  words: TimedWord[] | null;
  size: number;
  preparedAt: number;
}

export interface StudioMixSettings {
  music: number;
  guide: number;
  voice: number;
  echo: number;
  reverb: number;
  key: number;
}

export interface Recording {
  id: number;
  trackId: number | null;
  title: string;
  voicePath: string;
  mixPath: string | null;
  createdAt: number;
  duration: number;
  songStart: number;
  latencyMs: number;
  nudgeMs: number;
  mix: StudioMixSettings;
  score: number | null;
  lineScores: number[] | null;
  /** Sung over the phone speaker: the mic also caught the music, so it's in the voice track. */
  onSpeaker: boolean;
  /** From the song, when it's still in the library. */
  artist: string | null;
  /** Its own cover if set, else the song's. */
  artwork: string | null;
  /** The cover picked for this recording (null: the song's). */
  ownArtwork: string | null;
  /** Layering: the recording this one was sung over (null for a first take, or once it's deleted). */
  baseId: number | null;
  /** Layering: the earlier recording(s) mixed over the whole song, sung over for this one. */
  backingPath: string | null;
  /** Voices in this recording (1 for a plain take). */
  layers: number;
  /** The guide singer is mixed into the backing (the key was changed): it can't be adjusted. */
  guideBaked: boolean;
  /** Song stretch the mix covers (seconds): where it starts and ends in the song. */
  mixStart: number;
  mixEnd: number | null;
}

const parse = <T>(s: string | null, fallback: T): T => {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
};

export async function getStudioAsset(db: Db, trackId: number): Promise<StudioAsset | null> {
  const r = await db.get<{
    track_id: number;
    model: string;
    instrumental_path: string;
    vocals_path: string;
    melody: string | null;
    words: string | null;
    size: number;
    prepared_at: number;
  }>('SELECT * FROM studio_assets WHERE track_id = ?', [trackId]);
  if (!r) return null;
  return {
    trackId: r.track_id,
    model: r.model,
    instrumentalPath: r.instrumental_path,
    vocalsPath: r.vocals_path,
    melody: parse<MelodyNote[]>(r.melody, []),
    words: parse<TimedWord[] | null>(r.words, null),
    size: r.size,
    preparedAt: r.prepared_at,
  };
}

export async function saveStudioAsset(db: Db, a: StudioAsset): Promise<void> {
  await db.run(
    `INSERT OR REPLACE INTO studio_assets
       (track_id, model, instrumental_path, vocals_path, melody, words, size, prepared_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      a.trackId,
      a.model,
      a.instrumentalPath,
      a.vocalsPath,
      JSON.stringify(a.melody),
      a.words ? JSON.stringify(a.words) : null,
      a.size,
      a.preparedAt,
    ],
  );
}

export async function deleteStudioAsset(db: Db, trackId: number): Promise<void> {
  await db.run('DELETE FROM studio_assets WHERE track_id = ?', [trackId]);
}

/** Prepared songs, newest first, with their titles (for Settings → Studio). */
export async function listStudioAssets(db: Db): Promise<
  {
    trackId: number;
    title: string;
    artist: string | null;
    artwork: string | null;
    size: number;
    instrumentalPath: string;
    vocalsPath: string;
  }[]
> {
  return db.all(
    `SELECT s.track_id AS trackId, t.title, ar.name AS artist,
       COALESCE(t.artwork_path, al.artwork_path) AS artwork, s.size,
       s.instrumental_path AS instrumentalPath, s.vocals_path AS vocalsPath
     FROM studio_assets s JOIN tracks t ON t.id = s.track_id
       LEFT JOIN artists ar ON ar.id = t.artist_id LEFT JOIN albums al ON al.id = t.album_id
     ORDER BY s.prepared_at DESC`,
  );
}

/** Prepared songs whose words haven't been timed yet (prepared in the background or before a speech model). */
export async function untimedStudioAssets(db: Db): Promise<number[]> {
  return (
    await db.all<{ id: number }>(
      'SELECT track_id AS id FROM studio_assets WHERE words IS NULL ORDER BY prepared_at',
    )
  ).map((r) => r.id);
}

export async function setStudioWords(db: Db, trackId: number, words: TimedWord[]): Promise<void> {
  await db.run('UPDATE studio_assets SET words = ? WHERE track_id = ?', [
    JSON.stringify(words),
    trackId,
  ]);
}

export async function preparedTrackIds(db: Db): Promise<Set<number>> {
  return new Set(
    (await db.all<{ id: number }>('SELECT track_id AS id FROM studio_assets')).map((r) => r.id),
  );
}

// ---------- Recordings ----------

const RECORDING_SELECT = `
  SELECT r.*, ar.name AS artist,
    COALESCE(r.artwork_path, t.artwork_path, al.artwork_path) AS artwork
  FROM recordings r
  LEFT JOIN tracks t ON t.id = r.track_id
  LEFT JOIN artists ar ON ar.id = t.artist_id
  LEFT JOIN albums al ON al.id = t.album_id`;

interface RecordingRow {
  id: number;
  track_id: number | null;
  title: string;
  voice_path: string;
  mix_path: string | null;
  created_at: number;
  duration: number;
  song_start: number;
  latency_ms: number;
  nudge_ms: number;
  mix: string;
  score: number | null;
  line_scores: string | null;
  on_speaker: number;
  artist: string | null;
  artwork: string | null;
  artwork_path: string | null;
  base_id: number | null;
  backing_path: string | null;
  layers: number;
  guide_baked: number;
  mix_start: number | null;
  mix_end: number | null;
}

const toRecording = (r: RecordingRow): Recording => ({
  id: r.id,
  trackId: r.track_id,
  title: r.title,
  voicePath: r.voice_path,
  mixPath: r.mix_path,
  createdAt: r.created_at,
  duration: r.duration,
  songStart: r.song_start,
  latencyMs: r.latency_ms,
  nudgeMs: r.nudge_ms,
  mix: parse<StudioMixSettings>(r.mix, {
    music: 1,
    guide: 0,
    voice: 0.8,
    echo: 0,
    reverb: 0.25,
    key: 0,
  }),
  score: r.score,
  lineScores: parse<number[] | null>(r.line_scores, null),
  onSpeaker: !!r.on_speaker,
  artist: r.artist,
  artwork: r.artwork,
  ownArtwork: r.artwork_path,
  baseId: r.base_id,
  backingPath: r.backing_path,
  layers: r.layers ?? 1,
  guideBaked: !!r.guide_baked,
  mixStart: r.mix_start ?? r.song_start,
  mixEnd: r.mix_end,
});

export async function listRecordings(db: Db): Promise<Recording[]> {
  return (await db.all<RecordingRow>(`${RECORDING_SELECT} ORDER BY r.created_at DESC`)).map(
    toRecording,
  );
}

export async function getRecording(db: Db, id: number): Promise<Recording | null> {
  const r = await db.get<RecordingRow>(`${RECORDING_SELECT} WHERE r.id = ?`, [id]);
  return r ? toRecording(r) : null;
}

export async function addRecording(
  db: Db,
  r: Omit<
    Recording,
    | 'id'
    | 'artist'
    | 'artwork'
    | 'ownArtwork'
    | 'baseId'
    | 'backingPath'
    | 'layers'
    | 'guideBaked'
    | 'mixStart'
    | 'mixEnd'
  > &
    Partial<Pick<Recording, 'baseId' | 'backingPath' | 'layers' | 'guideBaked' | 'mixStart' | 'mixEnd'>>,
): Promise<number> {
  const res = await db.run(
    `INSERT INTO recordings (track_id, title, voice_path, mix_path, created_at, duration, song_start, latency_ms,
       nudge_ms, mix, score, line_scores, on_speaker, base_id, backing_path, layers, guide_baked, mix_start, mix_end)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      r.trackId,
      r.title,
      r.voicePath,
      r.mixPath,
      r.createdAt,
      r.duration,
      r.songStart,
      r.latencyMs,
      r.nudgeMs,
      JSON.stringify(r.mix),
      r.score,
      r.lineScores ? JSON.stringify(r.lineScores) : null,
      r.onSpeaker ? 1 : 0,
      r.baseId ?? null,
      r.backingPath ?? null,
      r.layers ?? 1,
      r.guideBaked ? 1 : 0,
      r.mixStart ?? null,
      r.mixEnd ?? null,
    ],
  );
  return res.lastInsertRowId;
}

export async function updateRecording(
  db: Db,
  id: number,
  patch: Partial<
    Pick<
      Recording,
      | 'title'
      | 'mixPath'
      | 'mix'
      | 'nudgeMs'
      | 'duration'
      | 'ownArtwork'
      | 'latencyMs'
      | 'mixEnd'
      | 'voicePath'
    >
  >,
): Promise<void> {
  const sets: string[] = [];
  const params: (string | number | null)[] = [];
  if (patch.title !== undefined) sets.push('title = ?') && params.push(patch.title);
  if (patch.mixEnd !== undefined) sets.push('mix_end = ?') && params.push(patch.mixEnd);
  if (patch.mixPath !== undefined) sets.push('mix_path = ?') && params.push(patch.mixPath);
  if (patch.voicePath !== undefined) sets.push('voice_path = ?') && params.push(patch.voicePath);
  if (patch.mix !== undefined) sets.push('mix = ?') && params.push(JSON.stringify(patch.mix));
  if (patch.nudgeMs !== undefined) sets.push('nudge_ms = ?') && params.push(patch.nudgeMs);
  if (patch.duration !== undefined) sets.push('duration = ?') && params.push(patch.duration);
  if (patch.latencyMs !== undefined) sets.push('latency_ms = ?') && params.push(patch.latencyMs);
  if (patch.ownArtwork !== undefined)
    sets.push('artwork_path = ?') && params.push(patch.ownArtwork);
  if (!sets.length) return;
  await db.run(`UPDATE recordings SET ${sets.join(', ')} WHERE id = ?`, [...params, id]);
}

/**
 * Your personal best for a song: the highest score among its scored recordings (layers aren't
 * scored), leaving out `exceptId` (e.g. the recording being looked at). Null if none.
 */
export async function bestScore(db: Db, trackId: number, exceptId?: number): Promise<number | null> {
  const r = await db.get<{ best: number | null }>(
    'SELECT MAX(score) AS best FROM recordings WHERE track_id = ? AND score IS NOT NULL AND id != ?',
    [trackId, exceptId ?? -1],
  );
  return r?.best ?? null;
}

export async function deleteRecording(db: Db, id: number): Promise<void> {
  await db.run('DELETE FROM recordings WHERE id = ?', [id]);
}
