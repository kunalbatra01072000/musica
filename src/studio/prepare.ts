import { Directory, File, Paths } from 'expo-file-system';
import { create } from 'zustand';

import { openDb } from '../db/client';
import type { TrackRow } from '../db/repos/library';
import {
  deleteStudioAsset,
  getStudioAsset,
  listStudioAssets,
  preparedTrackIds,
  saveStudioAsset,
  type StudioAsset,
} from '../db/repos/studio';
import { absUri } from '../lib/paths';
import { autoTranscribing, cancelGeneration, installedModel, transcribeWords } from '../lyrics/generate';
import { MusicaStudio } from '../native/studio';
import { bumpLibrary } from '../store/library';
import { melodyFromPitch } from './melody';
import { STUDIO_MODEL, studioModelFile, studioModelInstalled } from './model';

export const STUDIO_DIR = 'studio';
const HOP_MS = 20;

export type PrepareStage = 'separate' | 'melody' | 'words';

interface PrepareState {
  trackId: number | null;
  stage: PrepareStage | null;
  progress: number;
  /** The karaoke screen is open. */
  singing: boolean;
}

export const usePrepare = create<PrepareState>(() => ({ trackId: null, stage: null, progress: 0, singing: false }));

/** Background lyrics wait while Studio is preparing a song or you're singing (CPU and memory). */
export const studioBusy = () => {
  const s = usePrepare.getState();
  return s.trackId !== null || s.singing;
};

/** Called by the karaoke screen when it opens and closes. */
export function setSinging(on: boolean): void {
  usePrepare.setState({ singing: on });
  if (on && autoTranscribing()) cancelGeneration();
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
  if (usePrepare.getState().trackId !== null) throw new Error('Another song is being prepared');
  // Two big models at once can run the phone out of memory; background lyrics resume afterwards.
  if (autoTranscribing()) cancelGeneration();
  cancelled = false;
  const set = (stage: PrepareStage, progress: number) =>
    usePrepare.setState({ trackId: t.id, stage, progress });
  set('separate', 0);
  const rel = `${STUDIO_DIR}/${t.id}`;
  const dir = new Directory(Paths.document, STUDIO_DIR, String(t.id));
  const sub = studio.addListener('onSeparateProgress', (e) => set('separate', e.progress * 0.85));
  try {
    dir.create({ idempotent: true, intermediates: true });
    await studio.separate(absUri(t.filePath)!, dir.uri, studioModelFile().uri);
    sub.remove();
    if (cancelled) throw new Error('Cancelled');

    set('melody', 0.86);
    const vocals = `${rel}/vocals.m4a`;
    const pitch = await studio.pitchTrack(absUri(vocals)!, HOP_MS);
    const melody = melodyFromPitch(pitch, HOP_MS / 1000);

    let words: StudioAsset['words'] = null;
    if (installedModel() && !cancelled) {
      set('words', 0.9);
      try {
        words = await transcribeWords(absUri(vocals)!, (p) => set('words', 0.9 + p * 0.1));
      } catch {
        // Lyrics still wipe line by line without word timings.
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
    usePrepare.setState({ trackId: null, stage: null, progress: 0 });
  }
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
