import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Platform, Share } from 'react-native';

import { openDb } from '../db/client';
import type { TrackRow } from '../db/repos/library';
import {
  addRecording,
  deleteRecording,
  getRecording,
  type Recording,
  type StudioAsset,
  type StudioMixSettings,
  updateRecording,
} from '../db/repos/studio';
import { absUri, deleteQuietly, uuid } from '../lib/paths';
import { MusicaStudio } from '../native/studio';
import { removeQueuedRecording, replaceQueuedRecording } from '../player/engine';
import { bumpLibrary } from '../store/library';
import { getSetting, setSetting } from '../db/repos/settings';
import { useRemixJob } from '../remix/job';
import { measureTakeDelay } from './align';
import { punchPlan } from './punch';
import { backingMix, layerMix, layerSpan } from './layers';
import { preparedAsset } from './prepare';

export const RECORDINGS_DIR = 'recordings';

export const fmtDate = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

const recordingsDir = () => {
  const d = new Directory(Paths.document, RECORDINGS_DIR);
  d.create({ idempotent: true, intermediates: true });
  return d;
};

/** Where a new take is recorded before it's saved (or discarded). */
export function newTakePath(): string {
  const d = new Directory(Paths.cache, 'takes');
  d.create({ idempotent: true, intermediates: true });
  return new File(d, `${uuid()}.m4a`).uri;
}

interface RenderOpts {
  /** What the voice is mixed onto (default: the song's music); a layer's backing. */
  instrumental?: string;
  /** Song stretch to mix (default: the take). */
  span?: [number, number];
}

async function renderMix(
  asset: StudioAsset,
  voiceRel: string,
  mix: StudioMixSettings,
  songStart: number,
  offsetMs: number,
  opts: RenderOpts = {},
): Promise<{ rel: string; duration: number }> {
  const studio = MusicaStudio;
  if (!studio) throw new Error('Install the latest musica build to use Studio');
  const rel = `${RECORDINGS_DIR}/${uuid()}.m4a`;
  recordingsDir();
  const r = await studio.render({
    instrumental: opts.instrumental ?? absUri(asset.instrumentalPath)!,
    vocals: absUri(asset.vocalsPath)!,
    voice: absUri(voiceRel)!,
    out: absUri(rel)!,
    mix,
    songStart,
    offsetMs,
    ...(opts.span ? { spanFrom: opts.span[0], spanTo: opts.span[1] } : {}),
  });
  return { rel, duration: r.duration };
}

// ---------- Punch-in (re-sing one line) ----------

const PUNCH_UNDO_KEY = (id: number) => `studio.punchUndo.${id}`;

/** What Undo puts back after re-singing a line: the voice before it. */
interface PunchUndo {
  voicePath: string;
}

/** This build can splice a line into a take (it has the remix renderer). */
export const punchInAvailable = () => !!MusicaStudio?.renderMix;

/**
 * Splices a re-sung line (a short take, from newTakePath) into a recording's voice and mixes it
 * again. The previous voice is kept for Undo (one level) until the next punch-in or Undo.
 */
export async function punchInRecording(
  id: number,
  take: { voiceUri: string; songStart: number; latencyMs: number; takeSeconds: number },
  region: [number, number],
): Promise<void> {
  const studio = MusicaStudio;
  if (!studio?.renderMix) throw new Error('Install the latest musica build to re-sing a line');
  if (useRemixJob.getState().running) throw new Error('A remix is being made. Try again when it’s done');
  const db = await openDb();
  const r = await getRecording(db, id);
  if (!r) throw new Error('Recording not found');
  if (r.backingPath) throw new Error('Lines can be re-sung on a first take, not on a layer');
  const voice = new File(absUri(r.voicePath)!);
  if (!voice.exists) throw new Error('This recording’s voice is missing');
  const original = {
    path: voice.uri,
    songStart: r.songStart,
    offsetMs: r.latencyMs + r.nudgeMs,
    duration: voiceLength(r),
  };
  const plan = punchPlan(
    original,
    {
      path: take.voiceUri,
      songStart: take.songStart,
      offsetMs: take.latencyMs + r.nudgeMs,
      duration: take.takeSeconds,
    },
    region,
  );
  if (!plan) throw new Error('That line isn’t inside this take');
  const rel = `${RECORDINGS_DIR}/${uuid()}-voice.m4a`;
  recordingsDir();
  await studio.renderMix(JSON.stringify(plan), absUri(rel)!);
  deleteQuietly(take.voiceUri);
  // One level of Undo: the voice before this line was re-sung.
  const prev = await getSetting<PunchUndo | null>(db, PUNCH_UNDO_KEY(id), null);
  if (prev) deleteQuietly(prev.voicePath);
  await setSetting(db, PUNCH_UNDO_KEY(id), { voicePath: r.voicePath });
  await updateRecording(db, id, { voicePath: rel });
  // Speaker takes are lined up again from the new voice (remixRecording measures it).
  await remixRecording(id, r.mix, r.nudgeMs);
}

/** A line was re-sung on this recording and can be undone. */
export async function canUndoPunchIn(id: number): Promise<boolean> {
  const undo = await getSetting<PunchUndo | null>(await openDb(), PUNCH_UNDO_KEY(id), null);
  return !!undo && new File(absUri(undo.voicePath)!).exists;
}

/** Puts back the voice from before the last re-sung line. */
export async function undoPunchIn(id: number): Promise<void> {
  const db = await openDb();
  const undo = await getSetting<PunchUndo | null>(db, PUNCH_UNDO_KEY(id), null);
  const r = await getRecording(db, id);
  if (!undo || !r) throw new Error('Nothing to undo');
  await updateRecording(db, id, { voicePath: undo.voicePath });
  await setSetting(db, PUNCH_UNDO_KEY(id), null);
  deleteQuietly(r.voicePath);
  await remixRecording(id, r.mix, r.nudgeMs);
}

function voiceLength(r: Recording): number {
  // A plain take's mix runs from its start to 1.5 s after its voice ends (cut at the song's end,
  // which only shortens it), so this never reads past the end of the voice file.
  return Math.max(1, r.duration - 1.5);
}

// ---------- Vocal layering ----------

/** This build can sing over a recording (its renderer mixes a chosen stretch of the song). */
export const layeringAvailable = () => !!MusicaStudio?.renderSpan;

/** A recording turned into something to sing over. */
export interface Backing {
  base: Recording;
  /** file:// of the backing in the cache (moved into the library when the layer is kept). */
  uri: string;
  /** The guide singer is in the backing (the key was changed): it can't be turned up or down. */
  guideBaked: boolean;
}

export { backingMix, layerMix, layerSpan };

/**
 * Mixes a recording over the whole song, to sing another layer over: the music (in the take's
 * key), your voice with its effects and, when the key was changed, the guide singer.
 */
export async function prepareBacking(base: Recording, asset: StudioAsset): Promise<Backing> {
  const studio = MusicaStudio;
  if (!studio?.renderSpan) throw new Error('Install the latest musica build to sing over a recording');
  const { mix, guideBaked } = backingMix(base);
  const d = new Directory(Paths.cache, 'takes');
  d.create({ idempotent: true, intermediates: true });
  const out = new File(d, `${uuid()}-backing.m4a`).uri;
  await studio.render({
    instrumental: base.backingPath ? absUri(base.backingPath)! : absUri(asset.instrumentalPath)!,
    vocals: absUri(asset.vocalsPath)!,
    voice: absUri(base.voicePath)!,
    out,
    mix,
    songStart: base.songStart,
    offsetMs: base.latencyMs + base.nudgeMs,
    spanFrom: 0,
    // Past the end: the renderer stops at the song's end.
    spanTo: 24 * 3600,
  });
  return { base, uri: out, guideBaked };
}

export interface Take {
  track: TrackRow;
  asset: StudioAsset;
  /** file:// of the recorded voice (from newTakePath). */
  voiceUri: string;
  songStart: number;
  /** Length of the recorded voice, seconds. */
  takeSeconds: number;
  latencyMs: number;
  mix: StudioMixSettings;
  score: number | null;
  lineScores: (number | null)[] | null;
  onSpeaker: boolean;
  /** Sung over a recording: this voice is mixed onto it. */
  layer?: Backing | null;
}

/** Keeps a take: moves the voice into the library, mixes it with the song and lists it. */
export async function saveTake(take: Take): Promise<number> {
  const voiceRel = `${RECORDINGS_DIR}/${uuid()}-voice.m4a`;
  recordingsDir();
  new File(take.voiceUri).moveSync(new File(absUri(voiceRel)!));
  const layer = take.layer ?? null;
  let backingRel: string | null = null;
  if (layer) {
    backingRel = `${RECORDINGS_DIR}/${uuid()}-backing.m4a`;
    new File(layer.uri).moveSync(new File(absUri(backingRel)!));
  }
  const mix = layer ? layerMix(take.mix, layer.guideBaked) : take.mix;
  const span = layer ? layerSpan(layer.base, take.songStart, take.takeSeconds) : null;
  const { rel, duration } = await renderMix(
    take.asset,
    voiceRel,
    mix,
    take.songStart,
    take.latencyMs,
    backingRel && span ? { instrumental: absUri(backingRel)!, span } : {},
  );
  const db = await openDb();
  const id = await addRecording(db, {
    trackId: take.track.id,
    title: layer ? layer.base.title : take.track.title,
    voicePath: voiceRel,
    mixPath: rel,
    createdAt: Date.now(),
    duration,
    songStart: take.songStart,
    latencyMs: take.latencyMs,
    nudgeMs: 0,
    // A layer keeps the key it was sung in (that of the first take), though it renders at 0.
    mix: layer ? { ...mix, key: layer.base.mix.key } : mix,
    score: take.score,
    lineScores: take.lineScores?.map((s) => s ?? -1) ?? null,
    onSpeaker: take.onSpeaker,
    ...(layer && span
      ? {
          baseId: layer.base.id,
          backingPath: backingRel,
          layers: layer.base.layers + 1,
          guideBaked: layer.guideBaked,
          mixStart: span[0],
          mixEnd: span[0] + duration,
        }
      : {}),
  });
  bumpLibrary();
  return id;
}

/** Re-mixes a recording with new levels / effects / timing. */
export async function remixRecording(
  id: number,
  mix: StudioMixSettings,
  nudgeMs: number,
): Promise<void> {
  const db = await openDb();
  const r = await getRecording(db, id);
  if (!r) throw new Error('Recording not found');
  if (r.trackId === null) throw new Error('The song is no longer in your library');
  const asset = await preparedAsset(r.trackId);
  if (!asset) throw new Error('Prepare the song for karaoke again to re-mix');
  // A layer is mixed onto its backing (the earlier takes), over the stretch it covered.
  const backing = r.backingPath ? absUri(r.backingPath)! : null;
  if (backing && !new File(backing).exists) throw new Error('This recording’s backing is missing');
  const music = backing ?? absUri(asset.instrumentalPath)!;
  // Speaker takes are lined up with the song the mic picked up (older ones were saved with the
  // reported delay, which left the music doubled).
  const measured = r.onSpeaker ? await measureTakeDelay(absUri(r.voicePath)!, music, r.songStart) : null;
  const latencyMs = measured ?? r.latencyMs;
  const finalMix = backing ? layerMix(mix, r.guideBaked) : mix;
  const span: [number, number] | undefined = backing
    ? [r.mixStart, r.mixEnd ?? r.mixStart + r.duration]
    : undefined;
  const { rel, duration } = await renderMix(
    asset,
    r.voicePath,
    finalMix,
    r.songStart,
    latencyMs + nudgeMs,
    backing ? { instrumental: backing, span } : {},
  );
  const old = r.mixPath;
  await updateRecording(db, id, {
    mix: backing ? { ...finalMix, key: r.mix.key } : finalMix,
    nudgeMs,
    mixPath: rel,
    duration,
    latencyMs,
    ...(span ? { mixEnd: span[0] + duration } : {}),
  });
  const fresh = await getRecording(db, id);
  if (fresh) await replaceQueuedRecording(recordingAsTrack(fresh));
  if (old) deleteQuietly(old);
  bumpLibrary();
}

export async function renameRecording(id: number, title: string): Promise<void> {
  const db = await openDb();
  await updateRecording(db, id, { title: title.trim() || 'Recording' });
  const fresh = await getRecording(db, id);
  if (fresh) await replaceQueuedRecording(recordingAsTrack(fresh));
  bumpLibrary();
}

export async function removeRecording(r: Recording): Promise<void> {
  await removeQueuedRecording(-r.id);
  await deleteRecording(await openDb(), r.id);
  deleteQuietly(r.voicePath);
  deleteQuietly(r.mixPath);
  if (r.backingPath) deleteQuietly(r.backingPath);
  if (r.ownArtwork) deleteQuietly(r.ownArtwork);
  const db = await openDb();
  const undo = await getSetting<PunchUndo | null>(db, PUNCH_UNDO_KEY(r.id), null);
  if (undo) {
    deleteQuietly(undo.voicePath);
    await setSetting(db, PUNCH_UNDO_KEY(r.id), null);
  }
  bumpLibrary();
}

let sharing = false;

export async function shareRecording(r: Recording): Promise<void> {
  if (!r.mixPath) throw new Error('Nothing to share yet');
  // A second tap while the share sheet opens would fail (or stack a second sheet).
  if (sharing) return;
  sharing = true;
  try {
    const src = new File(absUri(r.mixPath)!);
    if (!src.exists) throw new Error('This recording’s audio is missing. Try Re-mix');
    // Shared under its title, as an audio (.m4a) file rather than an anonymous MPEG-4 one that
    // some apps take for a video. Plain characters only: some share targets choke on others.
    const safe = r.title
      .replace(/[\\/:*?"<>|'’‘“”()[\]{}#%&+,;=@!$^`~.]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60);
    // Staged at the top of the cache like the backup export (which shares fine on iOS), replacing
    // the last shared recording.
    for (const old of new Directory(Paths.cache).list())
      if (old instanceof File && old.name.endsWith(' - musica.m4a')) old.delete();
    // Earlier versions staged copies in cache/share.
    const legacy = new Directory(Paths.cache, 'share');
    if (legacy.exists) legacy.delete();
    const copy = new File(Paths.cache, `${safe || 'Recording'} - musica.m4a`);
    src.copy(copy);
    const opts = { mimeType: 'audio/x-m4a', UTI: 'com.apple.m4a-audio', dialogTitle: r.title };
    try {
      await Sharing.shareAsync(copy.uri, opts);
    } catch (e) {
      if (Platform.OS !== 'ios') throw e;
      console.warn('shareAsync failed', e);
      // iOS: the share sheet can't find a screen to show on for a moment right after a tap
      // ("Cannot determine currently presented view controller"): try again shortly, then
      // React Native's own share sheet, which finds its screen differently.
      await new Promise((ok) => setTimeout(ok, 400));
      try {
        await Sharing.shareAsync(copy.uri, opts);
      } catch (again) {
        console.warn('shareAsync failed again, using the system share sheet', again);
        try {
          await Share.share({ url: copy.uri, title: r.title });
        } catch {
          // Show why it failed (the first error says the most).
          throw e;
        }
      }
    }
  } finally {
    sharing = false;
  }
}

/** Sets the recording's own cover (null: back to the song's). */
export async function setRecordingCover(r: Recording, path: string | null): Promise<void> {
  await updateRecording(await openDb(), r.id, { ownArtwork: path });
  if (r.ownArtwork && r.ownArtwork !== path) deleteQuietly(r.ownArtwork);
  const fresh = await getRecording(await openDb(), r.id);
  if (fresh) await replaceQueuedRecording(recordingAsTrack(fresh));
  bumpLibrary();
}

/** A recording as a playable row for the regular player (negative id; see isRecording). */
export function recordingAsTrack(r: Recording): TrackRow {
  return {
    id: -r.id,
    title: r.title,
    artist: r.artist ? `You · ${r.artist}` : 'You',
    artistId: null,
    album: 'My recordings',
    albumId: null,
    albumArtist: null,
    artwork: r.artwork,
    palette: null,
    ownArtwork: null,
    duration: r.duration,
    trackNo: null,
    discNo: null,
    year: null,
    composer: null,
    favorite: 0,
    rating: 0,
    playCount: 0,
    lastPlayedAt: null,
    addedAt: r.createdAt,
    filePath: r.mixPath ?? r.voicePath,
    format: 'm4a',
    originalName: `${r.title}.m4a`,
    bitrate: 256,
    longForm: 0,
    longFormPref: 0,
    resumePosition: null,
  };
}
