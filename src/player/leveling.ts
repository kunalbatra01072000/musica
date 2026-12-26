import { File, Paths } from 'expo-file-system';
import { AppState } from 'react-native';
import { create } from 'zustand';

import { openDb } from '../db/client';
import { getSetting, setSetting } from '../db/repos/settings';
import { heavyJobBusy } from '../lib/heavyJobs';
import { absUri } from '../lib/paths';
import { MusicaMedia } from '../native/media';
import { setTrackGain } from './engine';
import { blockEnergies, integratedLoudness, type LevelMode, trackLevel } from './loudness';
import { currentTrack, usePlayer } from './store';

const KEY = 'player.leveling';
const SR = 16000;
/** Where in a song to listen (fractions of its length), and for how long each time. */
const SPOTS = [0.2, 0.4, 0.6, 0.8];
const SPOT_SECONDS = 6;

interface LevelingState {
  mode: LevelMode;
  /** Songs still to measure while levelling is on (null when not measuring). */
  left: number | null;
}

export const useLeveling = create<LevelingState>(() => ({ mode: 'off', left: null }));

/** Songs that couldn't be decoded this launch (not retried until the next one). */
const failed = new Set<number>();
let running = false;
/** Album loudness worked out from its songs, per album (cleared when songs are measured). */
const albumCache = new Map<number, number | null>();

async function albumLoudness(albumId: number | null): Promise<number | null> {
  if (albumId == null) return null;
  if (albumCache.has(albumId)) return albumCache.get(albumId)!;
  const db = await openDb();
  // Mean of the songs' energies, in LUFS (an album's loudness is its overall level).
  const row = await db.get<{ e: number | null }>(
    'SELECT AVG(POWER(10, loudness / 10.0)) AS e FROM tracks WHERE album_id = ? AND loudness IS NOT NULL',
    [albumId],
  );
  const l = row?.e ? 10 * Math.log10(row.e) : null;
  albumCache.set(albumId, l);
  return l;
}

/** Sets the player's levelling gain for the song playing now. */
async function applyToCurrent(): Promise<void> {
  const { mode } = useLeveling.getState();
  const t = currentTrack(usePlayer.getState());
  if (!t || mode === 'off' || t.id < 0) {
    setTrackGain(1);
    return;
  }
  const album = mode === 'album' ? (t.albumLoudness ?? (await albumLoudness(t.albumId))) : null;
  // The song may have changed while the album was looked up.
  if (currentTrack(usePlayer.getState())?.id !== t.id) return;
  setTrackGain(trackLevel({ loudness: t.loudness, albumLoudness: album }, mode));
}

/** Measures one song: four short spots, decoded to 16 kHz mono, K-weighted and gated. */
export async function measureTrack(filePath: string, duration: number): Promise<number | null> {
  const media = MusicaMedia;
  if (!media) return null;
  const uri = absUri(filePath)!;
  const tmp = new File(Paths.cache, 'loudness.f32');
  const energies: number[] = [];
  const starts =
    duration > SPOT_SECONDS * 2
      ? SPOTS.map((f) => Math.max(0, Math.min(duration - SPOT_SECONDS, duration * f)))
      : [0];
  try {
    for (const start of starts) {
      const n = await media.decodePcm(uri, tmp.uri, start, SPOT_SECONDS, 'f32');
      if (n < SR / 2) continue;
      const bytes = await tmp.bytes();
      const aligned = new Uint8Array(bytes.length - (bytes.length % 4));
      aligned.set(bytes.subarray(0, aligned.length));
      energies.push(...blockEnergies(new Float32Array(aligned.buffer), SR));
      await new Promise((r) => setTimeout(r, 0));
    }
  } finally {
    if (tmp.exists) tmp.delete();
  }
  return integratedLoudness(energies);
}

async function countLeft(): Promise<number> {
  const db = await openDb();
  const row = await db.get<{ n: number }>(
    'SELECT COUNT(*) AS n FROM tracks WHERE loudness IS NULL',
  );
  return Math.max(0, (row?.n ?? 0) - failed.size);
}

/** Measures songs without a loudness yet, one at a time, in the foreground, around heavy jobs. */
async function measureAll(): Promise<void> {
  if (running || !MusicaMedia) return;
  running = true;
  try {
    const db = await openDb();
    useLeveling.setState({ left: await countLeft() });
    while (useLeveling.getState().mode !== 'off') {
      if (AppState.currentState !== 'active' || heavyJobBusy()) {
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      const skip = [...failed];
      // Recently played songs first: they're the likeliest to play next.
      const t = await db.get<{ id: number; filePath: string; duration: number; albumId: number }>(
        `SELECT id, file_path AS filePath, duration, album_id AS albumId FROM tracks
         WHERE loudness IS NULL ${skip.length ? `AND id NOT IN (${skip.join(',')})` : ''}
         ORDER BY last_played_at IS NULL, last_played_at DESC, added_at DESC LIMIT 1`,
      );
      if (!t) break;
      let l: number | null = null;
      try {
        l = await measureTrack(t.filePath, t.duration);
      } catch {
        l = null;
      }
      if (l === null) failed.add(t.id);
      else {
        await db.run('UPDATE tracks SET loudness = ? WHERE id = ?', [l, t.id]);
        albumCache.delete(t.albumId);
        // Queued copies of it pick up the new value.
        for (const q of usePlayer.getState().queue) if (q.id === t.id) q.loudness = l;
        if (currentTrack(usePlayer.getState())?.id === t.id) void applyToCurrent();
      }
      useLeveling.setState((s) => ({ left: Math.max(0, (s.left ?? 1) - 1) }));
    }
  } finally {
    running = false;
    useLeveling.setState({ left: null });
  }
}

export async function setLevelMode(mode: LevelMode): Promise<void> {
  useLeveling.setState({ mode });
  await setSetting(await openDb(), KEY, mode).catch(() => undefined);
  void applyToCurrent();
  if (mode !== 'off') void measureAll();
}

let started = false;

/** Measures songs that came in since (an import finished). */
export function levelNewTracks(): void {
  if (useLeveling.getState().mode !== 'off') void measureAll();
}

/** Loads the setting and follows the playing song. Call once at startup. */
export async function startLeveling(): Promise<void> {
  if (started) return;
  started = true;
  const mode = await getSetting<LevelMode>(await openDb(), KEY, 'off');
  useLeveling.setState({ mode });
  let lastId: number | undefined;
  usePlayer.subscribe((s) => {
    const id = currentTrack(s)?.id;
    if (id === lastId) return;
    lastId = id;
    void applyToCurrent();
  });
  void applyToCurrent();
  if (mode !== 'off') void measureAll();
}
