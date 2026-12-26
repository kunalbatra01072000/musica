import { Directory, File, Paths } from 'expo-file-system';
import { AppState, Platform } from 'react-native';
import { create } from 'zustand';

import { openDb } from '../db/client';
import type { TrackRow } from '../db/repos/library';
import {
  deleteStudioAsset,
  getStudioAsset,
  listStudioAssets,
  preparedTrackIds,
  saveStudioAsset,
  untimedStudioAssets,
  setStudioWords,
  type StudioAsset,
} from '../db/repos/studio';
import { absUri } from '../lib/paths';
import {
  autoTranscribing,
  cancelGeneration,
  installedModel,
  releaseSpeechModel,
  TranscribeCancelled,
  transcribeWords,
} from '../lyrics/generate';
import { MusicaStudio } from '../native/studio';
import { bumpLibrary } from '../store/library';
import { etaSeconds, fmtEta } from './eta';
import { melodyFromPitch } from './melody';
import { STUDIO_MODEL, studioModelFile, studioModelInstalled } from './model';

export const STUDIO_DIR = 'studio';
const HOP_MS = 20;

export type PrepareStage = 'separate' | 'melody' | 'words';

/** A song waiting to be (or being) prepared, with what the Karaoke screen shows for it. */
export interface QueuedSong {
  trackId: number;
  title: string;
  artist: string | null;
  artwork: string | null;
}

interface PrepareState {
  /** The song being prepared now (also used for its progress). */
  trackId: number | null;
  stage: PrepareStage | null;
  progress: number;
  /** When the song being prepared now started (ms), for the time left. */
  startedAt: number | null;
  current: QueuedSong | null;
  /** Waiting their turn, in order (not including `current`). */
  queue: QueuedSong[];
  /** Words being timed for an already prepared song (see timeWordsLater). */
  timingId: number | null;
  /** The karaoke screen is open. */
  singing: boolean;
  /** A lyric video is being made. */
  exporting: boolean;
}

export const usePrepare = create<PrepareState>(() => ({
  trackId: null,
  stage: null,
  progress: 0,
  startedAt: null,
  current: null,
  queue: [],
  timingId: null,
  singing: false,
  exporting: false,
}));

/** iOS doesn't let apps use the GPU in the background, which the speech model needs. */
export const canTimeWords = () => Platform.OS !== 'ios' || AppState.currentState === 'active';

/** Background lyrics wait while Studio is preparing a song or you're singing (CPU and memory). */
export const studioBusy = () => {
  const s = usePrepare.getState();
  return s.trackId !== null || s.timingId !== null || s.singing || s.exporting;
};

/** Called by the karaoke screen when it opens and closes. */
export function setSinging(on: boolean): void {
  usePrepare.setState({ singing: on });
  if (on && autoTranscribing()) cancelGeneration();
}

/** "about 3 min left" for the song being prepared (null early on, or for another song). */
export function usePrepareEta(trackId?: number): string | null {
  // Re-evaluated as progress arrives (every few seconds while separating).
  return usePrepare((s) =>
    s.startedAt === null || (trackId !== undefined && s.trackId !== trackId)
      ? null
      : fmtEta(etaSeconds(Date.now() - s.startedAt, s.progress)),
  );
}

/** Prepared parts of a song, if their files are still there. */
export async function preparedAsset(trackId: number): Promise<StudioAsset | null> {
  const db = await openDb();
  const a = await getStudioAsset(db, trackId);
  if (!a) return null;
  if (!new File(absUri(a.instrumentalPath)!).exists || !new File(absUri(a.vocalsPath)!).exists) {
    // e.g. restored from a backup without them: prepare again.
    await deleteStudioAsset(db, trackId);
    return null;
  }
  return a;
}

let cancelled = false;

export function cancelPrepare(): void {
  cancelled = true;
  MusicaStudio?.cancelSeparation();
  if (usePrepare.getState().stage === 'words') cancelGeneration();
}

const fileSize = (rel: string) => {
  try {
    return new File(absUri(rel)!).size ?? 0;
  } catch {
    return 0;
  }
};

/**
 * Gets a song ready for karaoke (once): separates the singer from the music, finds the melody
 * the singer sings, and (with the speech model) when each word is sung.
 */
export async function prepareSong(t: TrackRow): Promise<StudioAsset> {
  const studio = MusicaStudio;
  if (!studio) throw new Error('Install the latest musica build to use Studio');
  if (!studioModelInstalled()) throw new Error('The Studio model isn’t downloaded');
  // Two big models at once run the phone out of memory: background lyrics and word timing stop
  // (they resume later), a lyrics job you asked for finishes first, then the speech model is freed.
  if (autoTranscribing() || usePrepare.getState().timingId !== null) cancelGeneration();
  cancelled = false;
  const set = (stage: PrepareStage, progress: number) =>
    usePrepare.setState({ trackId: t.id, stage, progress });
  usePrepare.setState({ startedAt: Date.now() });
  set('separate', 0);
  // Timing the words takes minutes too, so it gets a real share of the bar.
  const sepEnd = installedModel() ? 0.7 : 0.9;
  const rel = `${STUDIO_DIR}/${t.id}`;
  const dir = new Directory(Paths.document, STUDIO_DIR, String(t.id));
  const sub = studio.addListener('onSeparateProgress', (e) => set('separate', e.progress * sepEnd));
  try {
    await releaseSpeechModel();
    if (cancelled) throw new Error('Cancelled');
    dir.create({ idempotent: true, intermediates: true });
    await studio.separate(absUri(t.filePath)!, dir.uri, studioModelFile().uri);
    sub.remove();
    if (cancelled) throw new Error('Cancelled');

    set('melody', sepEnd);
    const vocals = `${rel}/vocals.m4a`;
    const pitch = await studio.pitchTrack(absUri(vocals)!, HOP_MS);
    const melody = melodyFromPitch(pitch, HOP_MS / 1000);

    // null = not timed yet (done later, see timeWordsLater); [] = tried, none heard.
    let words: StudioAsset['words'] = null;
    if (installedModel() && !cancelled && canTimeWords()) {
      set('words', sepEnd + 0.05);
      try {
        words = await transcribeWords(absUri(vocals)!, (p) => set('words', sepEnd + 0.05 + p * (0.95 - sepEnd)));
      } catch {
        // Lyrics still wipe line by line; if musica went to the background, try again later.
        words = canTimeWords() ? [] : null;
      }
    }
    if (cancelled) throw new Error('Cancelled');
    const instrumental = `${rel}/instrumental.m4a`;
    const asset: StudioAsset = {
      trackId: t.id,
      model: STUDIO_MODEL.id,
      instrumentalPath: instrumental,
      vocalsPath: vocals,
      melody,
      words,
      size: fileSize(instrumental) + fileSize(vocals),
      preparedAt: Date.now(),
    };
    await saveStudioAsset(await openDb(), asset);
    bumpLibrary();
    return asset;
  } catch (e) {
    if (dir.exists) dir.delete();
    throw e;
  } finally {
    sub.remove();
    usePrepare.setState({ trackId: null, stage: null, progress: 0, startedAt: null });
  }
}

/**
 * Times the words of prepared songs that don't have them yet: prepared while musica was in the
 * background, or before a speech model was installed. One at a time, in the foreground, when
 * nothing else heavy is running.
 */
export async function timeWordsLater(): Promise<void> {
  // Not while songs are waiting to be separated: they need the memory.
  const idle = () => {
    const st = usePrepare.getState();
    return st.trackId === null && st.current === null && !st.queue.length && !st.singing && canTimeWords();
  };
  if (usePrepare.getState().timingId !== null || !installedModel() || !idle()) return;
  const db = await openDb();
  for (const id of await untimedStudioAssets(db)) {
    if (!idle()) return;
    const a = await preparedAsset(id);
    if (!a) continue;
    usePrepare.setState({ timingId: id });
    try {
      const words = await transcribeWords(absUri(a.vocalsPath)!);
      await setStudioWords(db, id, words);
    } catch (e) {
      // Stopped for a song being prepared, or musica went to the background: try again later.
      if (e instanceof TranscribeCancelled || !canTimeWords()) return;
      await setStudioWords(db, id, []);
    } finally {
      usePrepare.setState({ timingId: null });
    }
  }
  await releaseSpeechModel();
}

/** Removes a song's prepared parts (it's prepared again next time you sing it). */
export async function unprepareSong(trackId: number): Promise<void> {
  const dir = new Directory(Paths.document, STUDIO_DIR, String(trackId));
  if (dir.exists) dir.delete();
  await deleteStudioAsset(await openDb(), trackId);
  bumpLibrary();
}

/** Removes every prepared song. */
export async function clearPrepared(): Promise<void> {
  const db = await openDb();
  for (const a of await listStudioAssets(db)) await unprepareSong(a.trackId);
}

/**
 * At launch: removes prepared parts of songs that are gone (deleted from the library, or a
 * preparation that was interrupted) and takes that were never saved.
 */
export async function cleanupStudioFiles(): Promise<void> {
  const takes = new Directory(Paths.cache, 'takes');
  if (takes.exists) takes.delete();
  const root = new Directory(Paths.document, STUDIO_DIR);
  if (!root.exists) return;
  const keep = await preparedTrackIds(await openDb());
  for (const e of root.list()) {
    if (e instanceof Directory && !keep.has(Number(e.name))) e.delete();
  }
}
