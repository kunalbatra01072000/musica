import { File, Paths } from 'expo-file-system';
import { router } from 'expo-router';
import { AppState } from 'react-native';
import { create } from 'zustand';

import { openDb } from '../db/client';
import {
  albumTracks,
  getTracksByIds,
  insertTrack,
  setAlbumArtwork,
  setTrackArtwork,
  setTrackGenres,
  trackGenres,
  type TrackRow,
  UNKNOWN_ARTIST,
  upsertAlbum,
  upsertArtist,
} from '../db/repos/library';
import { getLyrics } from '../db/repos/lyrics';
import {
  addRemix,
  artistSongsByYear,
  decadeSongs,
  playedSince,
  getRhythm,
  remixTrackIds,
  saveRhythm,
  smartRemixSongs,
} from '../db/repos/remix';
import { getStudioAsset } from '../db/repos/studio';
import type { SmartRules } from '../playlists/rules';
import type { Db } from '../db/types';
import { storeArtwork } from '../lib/device';
import { absUri, MUSIC, relPath, uuid } from '../lib/paths';
import { parseLyrics } from '../lyrics/lrc';
import { decode } from '../ml/embedding';
import { MusicaMedia } from '../native/media';
import { MusicaStudio } from '../native/studio';
import { bumpLibrary } from '../store/library';
import { toast } from '../store/toast';
import {
  analyzeFeatures,
  analyzeRhythm,
  ANALYSIS_VERSION,
  lyricChorus,
  parseFeatures,
  RATE,
  type Rhythm,
  type TimedLine,
} from './analyze';
import { breathe } from './dsp';
import { canEdit, editName, planEdit } from './edit';
import { JOURNEYS } from './labels';
import { syncRemixLyrics } from './lyrics';
import { albumRemixSongs, pickEras } from './select';
import { remixLengthScale } from './settings';
import { estimateLength, lengthRecipe, planToLength } from './length';
import { type Recipe, type RemixPlan, type RemixSong } from './plan';
import { pruneReplacedRemixes } from './prune';
import { planVersus } from './versus';
import { applySound, SOUNDS } from './sound';
import { WEEK_MS, weekLabel, WEEKLY_SONGS } from './week';

export const REMIX_ARTIST = 'musica';
export const REMIX_ALBUM = 'musica Remixes';

export type RemixStage = 'analysing' | 'planning' | 'mixing' | 'saving';

export interface RemixRequest {
  kind: 'mix' | 'evolution' | 'album';
  /** Songs as picked (evolution / album: worked out from the artist / album). */
  trackIds?: number[];
  artistId?: number;
  artistName?: string;
  albumId?: number;
  /** Mixes: play in the picked order. Albums: keep the album's running order. */
  keepOrder?: boolean;
  /** Fixed for "Remix again"-style variations; random otherwise. */
  seed?: number;
  /** Remix length (PlanOptions.scale); album and evolution remixes default to Settings. */
  scale?: number;
  /** Evolution with songs swapped or removed: what each song shows while it plays. */
  captions?: Record<number, string>;
  /** Smart remix (kind 'mix'): the songs come from these rules, chosen when it's made. */
  rules?: SmartRules;
  /** The smart playlist the rules came from (names the remix). */
  rulesName?: string;
  /** Medley, decade megamix… (kept with the plan for Remix again). */
  recipe?: Recipe;
  /** Length (s) to land on; by default what the maker showed for these songs at `scale`. */
  target?: number;
}

interface RemixJobState {
  running: boolean;
  title: string | null;
  stage: RemixStage | null;
  /** Songs analysed so far / to analyse. */
  done: number;
  total: number;
  /** Overall 0..1. */
  progress: number;
}

export const useRemixJob = create<RemixJobState>(() => ({
  running: false,
  title: null,
  stage: null,
  done: 0,
  total: 0,
  progress: 0,
}));

let cancelled = false;

export const remixAvailable = () => !!MusicaMedia && !!MusicaStudio?.renderMix;

export function cancelRemixJob(): void {
  cancelled = true;
  MusicaStudio?.cancelRemix?.();
}

class Cancelled extends Error {}

const check = () => {
  if (cancelled) throw new Cancelled('Cancelled');
};

async function readFloats(uri: string): Promise<Float32Array> {
  const bytes = await new File(uri).bytes();
  const aligned = new Uint8Array(bytes.length - (bytes.length % 4));
  aligned.set(bytes.subarray(0, aligned.length));
  return new Float32Array(aligned.buffer);
}

/** The whole file as 16 kHz mono. */
async function decodeAll(uri: string): Promise<Float32Array> {
  const tmp = new File(Paths.cache, `remix-${uuid()}.f32`);
  try {
    await MusicaMedia!.decodePcm(uri, tmp.uri, 0, 0, 'f32');
    return await readFloats(tmp.uri);
  } finally {
    if (tmp.exists) tmp.delete();
  }
}

/** Cached analysis of a song (analysed now when missing or out of date). */
export async function rhythmFor(db: Db, t: Pick<TrackRow, 'id' | 'filePath'>): Promise<Rhythm> {
  const cached = await getRhythm(db, t.id, ANALYSIS_VERSION);
  if (cached) return cached;
  const media = MusicaMedia!;
  let r: Rhythm;
  if (media.remixFeatures) {
    // The FFTs run natively: in JS they take about a minute per song on a phone.
    const pcm = new File(Paths.cache, `remix-${uuid()}.f32`);
    const feats = new File(Paths.cache, `remix-${uuid()}.feat`);
    try {
      await media.decodePcm(absUri(t.filePath)!, pcm.uri, 0, 0, 'f32');
      await media.remixFeatures(pcm.uri, feats.uri);
      const bytes = await feats.bytes();
      r = await analyzeFeatures(
        parseFeatures(
          bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
        ),
      );
    } finally {
      for (const f of [pcm, feats]) if (f.exists) f.delete();
    }
  } else r = await analyzeRhythm(await decodeAll(absUri(t.filePath)!));
  await saveRhythm(db, t.id, r);
  return r;
}

/** Singing per bar (0..1) from the separated vocals: loud parts of the vocal track. */
export function vocalPerBar(vocals: Float32Array, bars: number[], duration: number): number[] {
  const db = bars.map((t, k) => {
    const a = Math.floor(t * RATE);
    const b = Math.min(
      vocals.length,
      Math.floor((bars[k + 1] ?? Math.min(duration, t + 2)) * RATE),
    );
    let s = 0;
    for (let i = a; i < b; i++) s += vocals[i]! * vocals[i]!;
    return 10 * Math.log10(1e-10 + s / Math.max(1, b - a));
  });
  const peak = Math.max(...db);
  return db.map((d) => Math.round(Math.max(0, Math.min(1, (d - (peak - 30)) / 18)) * 100) / 100);
}

/** Singing per bar from synced lyric lines. */
export function linesPerBar(lines: TimedLine[], bars: number[], duration: number): number[] {
  return bars.map((t, k) => {
    const end = bars[k + 1] ?? Math.min(duration, t + 2);
    let covered = 0;
    for (const l of lines) covered += Math.max(0, Math.min(end, l.end) - Math.max(t, l.start));
    return Math.round(Math.min(1, covered / Math.max(0.01, end - t)) * 100) / 100;
  });
}

async function syncedLines(db: Db, t: TrackRow): Promise<TimedLine[] | null> {
  const row = await getLyrics(db, t.id);
  if (!row?.synced) return null;
  const parsed = parseLyrics(row.content);
  if (!parsed.synced) return null;
  const lines = parsed.lines.filter((l) => l.text.trim() && !/^[♪\s]*$/.test(l.text));
  return lines.map((l, i) => ({
    start: l.time,
    end: Math.min(lines[i + 1]?.time ?? t.duration, l.time + 8),
    text: l.text,
  }));
}

function remixTitle(req: RemixRequest, songs: TrackRow[]): string {
  const base = remixBaseTitle(req, songs);
  return req.recipe?.sound ? `${base} (${SOUNDS[req.recipe.sound].title})` : base;
}

function remixBaseTitle(req: RemixRequest, songs: TrackRow[]): string {
  if (req.recipe?.mode === 'edit' && songs[0])
    return `${songs[0].title} (${editName(req.recipe.edit ?? 'extended', req.recipe.minutes)})`;
  if (req.recipe?.mode === 'versus' && songs.length === 2)
    return `${songs[0]!.title} vs ${songs[1]!.title}`;
  if (req.recipe?.mode === 'weekly') return `Your Week in a Mix · ${weekLabel(Date.now())}`;
  if (req.recipe?.decade) return `The ${req.recipe.decade}s: Megamix`;
  const base = req.rules
    ? `${req.rulesName?.trim() || baseTitle({ kind: 'mix' }, songs)}: Smart Remix`
    : baseTitle(req, songs);
  if (req.recipe?.mode === 'medley') return `${base.replace(/ Remix$/, '')}: Medley`;
  if (req.recipe?.journey)
    return `${base.replace(/ Remix$/, '')}: ${JOURNEYS[req.recipe.journey].name}`;
  return base;
}

function baseTitle(req: Pick<RemixRequest, 'kind' | 'artistName'>, songs: TrackRow[]): string {
  if (req.kind === 'evolution')
    return `${req.artistName ?? songs[0]?.artist ?? 'Artist'}: Evolution`;
  if (req.kind === 'album') return `${songs[0]?.album ?? 'Album'}: Album Remix`;
  const counts = new Map<string, number>();
  for (const s of songs) {
    const a = s.artist?.split(/,| feat\.| & /i)[0]?.trim();
    if (a && a !== UNKNOWN_ARTIST) counts.set(a, (counts.get(a) ?? 0) + 1);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([a]) => a);
  if (!top.length) return `Remix of ${songs.length} songs`;
  if (top.length === 1) return `${top[0]} Remix`;
  if (top.length === 2) return `${top[0]} × ${top[1]}`;
  return `${top[0]}, ${top[1]} & more`;
}

/** Library-relative paths → file URIs for the renderer. */
const forRenderer = (plan: RemixPlan): RemixPlan => ({
  ...plan,
  clips: plan.clips.map((c) => ({ ...c, path: absUri(c.path)! })),
});

async function chooseSongs(
  db: Db,
  req: RemixRequest,
): Promise<{ tracks: TrackRow[]; captions: Map<number, string> }> {
  const captions = new Map<number, string>();
  if (req.kind === 'evolution') {
    if (req.artistId === undefined) throw new Error('No artist');
    if (req.trackIds?.length) {
      // Picked on the evolution screen (songs swapped or removed), already in era order.
      const tracks = await getTracksByIds(db, req.trackIds);
      const byId = new Map(tracks.map((t) => [t.id, t]));
      for (const [id, caption] of Object.entries(req.captions ?? {}))
        captions.set(Number(id), caption);
      return { tracks: req.trackIds.map((id) => byId.get(id)!).filter(Boolean), captions };
    }
    const eras = pickEras(await artistSongsByYear(db, req.artistId));
    if (eras.length < 2)
      throw new Error('Not enough songs from different years for an evolution remix');
    for (const e of eras) captions.set(e.song.id, e.caption);
    const tracks = await getTracksByIds(
      db,
      eras.map((e) => e.song.id),
    );
    const byId = new Map(tracks.map((t) => [t.id, t]));
    return { tracks: eras.map((e) => byId.get(e.song.id)!).filter(Boolean), captions };
  }
  if (req.kind === 'album') {
    if (req.albumId === undefined) throw new Error('No album');
    return {
      tracks: albumRemixSongs(await albumTracks(db, req.albumId), await remixTrackIds(db)),
      captions,
    };
  }
  if (req.recipe?.mode === 'weekly') {
    const tracks = await playedSince(db, Date.now() - WEEK_MS, WEEKLY_SONGS);
    if (tracks.length < 2) throw new Error('Play a few more songs this week first');
    return { tracks, captions };
  }
  if (req.recipe?.decade) {
    const tracks = await decadeSongs(db, req.recipe.decade);
    for (const t of tracks) captions.set(t.id, String(t.releaseYear));
    if (tracks.length < 2) throw new Error(`Not enough songs from the ${req.recipe.decade}s`);
    return { tracks, captions };
  }
  if (req.rules) {
    const { tracks } = await smartRemixSongs(db, req.rules);
    if (tracks.length < 2)
      throw new Error(
        tracks.length
          ? 'Only one song matches these rules. A smart remix needs at least two'
          : 'No songs match these rules',
      );
    return { tracks, captions };
  }
  const ids = req.trackIds ?? [];
  const tracks = await getTracksByIds(db, ids);
  const byId = new Map(tracks.map((t) => [t.id, t]));
  return { tracks: ids.map((id) => byId.get(id)!).filter(Boolean), captions };
}

/**
 * Makes a remix and adds it to the library (album "musica Remixes"). Returns the new song's id,
 * or null when cancelled. Progress is in useRemixJob.
 */
export async function makeRemix(req: RemixRequest): Promise<number | null> {
  if (useRemixJob.getState().running) throw new Error('A remix is already being made');
  if (!remixAvailable()) throw new Error('Remixes need the latest app build');
  const studio = MusicaStudio!;
  cancelled = false;
  const db = await openDb();
  const set = (s: Partial<RemixJobState>) => useRemixJob.setState(s);
  set({ running: true, stage: 'analysing', done: 0, total: 0, progress: 0, title: null });
  let outFile: File | null = null;
  try {
    const { tracks, captions } = await chooseSongs(db, req);
    const single = req.recipe?.mode === 'edit';
    if (single ? tracks.length < 1 : tracks.length < 2) throw new Error('Pick at least two songs');
    const title = remixTitle(req, tracks);
    set({ total: tracks.length, title });

    // 1. Analyse (cached) and gather what helps the plan.
    const songs: RemixSong[] = [];
    for (const [i, t] of tracks.entries()) {
      check();
      const rhythm = await rhythmFor(db, t);
      const asset = await getStudioAsset(db, t.id);
      const lines = await syncedLines(db, t);
      let vocal: number[] | null = null;
      if (lines?.length) vocal = linesPerBar(lines, rhythm.bars, rhythm.duration);
      if (asset) {
        try {
          vocal = vocalPerBar(
            await decodeAll(absUri(asset.vocalsPath)!),
            rhythm.bars,
            rhythm.duration,
          );
        } catch {
          // Keep the lyrics-based guess.
        }
      }
      const emb = await db.get<{ embedding: string | null }>(
        'SELECT embedding FROM track_analysis WHERE track_id = ?',
        [t.id],
      );
      songs.push({
        id: t.id,
        title: t.title,
        artist: t.artist,
        path: t.filePath,
        rhythm,
        stems: asset ? { vocals: asset.vocalsPath, instrumental: asset.instrumentalPath } : null,
        vocal,
        lyricChorus: lines ? lyricChorus(lines) : [],
        embedding: emb?.embedding ? Array.from(decode(emb.embedding)) : null,
        plays: t.playCount,
        favorite: !!t.favorite,
        caption: captions.get(t.id),
      });
      set({ done: i + 1, progress: ((i + 1) / tracks.length) * 0.45 });
      await breathe();
    }

    // 2. Plan.
    check();
    set({ stage: 'planning' });
    const seed = req.seed ?? Math.floor(Math.random() * 2 ** 31);
    const scale = req.scale ?? (req.kind === 'mix' ? 1 : await remixLengthScale(req.kind));
    const edit = req.recipe?.mode === 'edit' ? (req.recipe.edit ?? 'extended') : null;
    if (edit && !canEdit(songs[0]!))
      throw new Error('This song has no steady beat for musica to edit on');
    const versus = req.recipe?.mode === 'versus';
    if (versus && (songs.length !== 2 || !songs[0]!.stems || !songs[1]!.stems))
      throw new Error('A vs B needs two songs prepared for karaoke');
    // The length the maker showed (stand-ins at this scale): the real songs are fitted to it.
    const target =
      req.target ??
      estimateLength(
        tracks.map((t) => t.duration),
        scale,
        req.kind,
        lengthRecipe(req.recipe),
      );
    const speed = req.recipe?.sound ? SOUNDS[req.recipe.sound].speed : 1;
    const made = versus
      ? planVersus(songs[0]!, songs[1]!, seed)
      : edit
        ? planEdit(songs[0]!, { seed, edit, minutes: req.recipe?.minutes })
        : {
            ...planToLength(
              songs,
              {
                seed,
                // A decade megamix plays oldest first.
                keepOrder: !!req.keepOrder || !!req.recipe?.decade,
                kind: req.kind,
                scale,
                recipe: req.recipe,
                features: { tape: !!studio.mixFeatures?.includes('tape') },
              },
              // Slowed / Sped up change the length afterwards.
              target * speed,
            ),
            ...(target > 0 ? { target: Math.round(target) } : {}),
          };
    // Slowed + reverb, Sped up (these change pitch, chosen explicitly) or Lo-fi.
    const sound = req.recipe?.sound;
    const plan = sound
      ? applySound(made, sound, {
          reverb: !!studio.mixFeatures?.includes('reverb'),
          crackle: !!studio.mixFeatures?.includes('crackle'),
        })
      : made;

    // 3. Render.
    check();
    set({ stage: 'mixing', progress: 0.47 });
    const name = `remix-${uuid()}.m4a`;
    outFile = new File(Paths.document, MUSIC, name);
    const sub = studio.addListener('onRemixProgress', (e) =>
      set({ progress: 0.47 + e.progress * 0.5 }),
    );
    let rendered: { duration: number };
    try {
      rendered = await studio.renderMix!(JSON.stringify(forRenderer(plan)), outFile.uri);
    } finally {
      sub.remove();
    }
    check();

    // 4. Cover and library entry.
    set({ stage: 'saving', progress: 0.98 });
    const art = [
      ...new Set(plan.order.map((id) => tracks.find((t) => t.id === id)?.artwork).filter(Boolean)),
    ] as string[];
    let artwork: Awaited<ReturnType<typeof storeArtwork>> | null = null;
    if (art.length && studio.collage) {
      const tmp = new File(Paths.cache, `remix-cover-${uuid()}.jpg`);
      try {
        await studio.collage(
          art.slice(0, 4).map((a) => absUri(a)!),
          tmp.uri,
        );
        artwork = await storeArtwork({ uri: tmp.uri });
      } catch {
        artwork = null;
      } finally {
        if (tmp.exists) tmp.delete();
      }
    }
    const genreCounts = new Map<string, number>();
    for (const t of tracks)
      for (const g of await trackGenres(db, t.id))
        genreCounts.set(g.name, (genreCounts.get(g.name) ?? 0) + 1);
    const genres = [...genreCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 2)
      .map(([g]) => g);
    const now = Date.now();
    const year = new Date(now).getFullYear();
    const trackId = await db.tx(async () => {
      const artistId = await upsertArtist(db, REMIX_ARTIST);
      const album = await upsertAlbum(db, {
        title: REMIX_ALBUM,
        albumArtist: REMIX_ARTIST,
        year,
        addedAt: now,
      });
      const id = await insertTrack(db, {
        filePath: relPath(MUSIC, name),
        fileHash: `remix:${name}`,
        originalName: name,
        format: 'm4a',
        size: outFile!.size ?? 0,
        duration: rendered.duration,
        bitrate: 256,
        sampleRate: 44100,
        title,
        artistId,
        albumId: album.id,
        year,
        addedAt: now,
        originalTags: {
          title,
          artist: REMIX_ARTIST,
          album: REMIX_ALBUM,
          albumArtist: REMIX_ARTIST,
          genres,
          trackNo: null,
          discNo: null,
          year,
          composer: null,
        },
      });
      if (genres.length) await setTrackGenres(db, id, genres);
      if (artwork) {
        await setTrackArtwork(db, [id], artwork.path, artwork.palette);
        if (!album.artwork)
          await setAlbumArtwork(db, album.id, artwork.path, artwork.palette, true);
      }
      await addRemix(db, {
        trackId: id,
        kind: req.kind,
        artistId: req.artistId ?? null,
        albumId: req.albumId ?? null,
        sources: tracks.map((t) => t.id),
        keepOrder: !!req.keepOrder,
        plan,
        seed,
        createdAt: now,
        rules: req.rules ?? null,
        rulesName: req.rules ? (req.rulesName ?? null) : null,
      });
      return id;
    });
    outFile = null;
    try {
      await syncRemixLyrics(db, trackId);
    } catch {
      // Lyrics are a bonus; the remix itself is saved.
    }
    // An artist has one evolution and an album one remix: this one replaces the previous take.
    if (req.kind !== 'mix' || req.recipe?.mode === 'weekly')
      await pruneReplacedRemixes(trackId).catch(() => {});
    bumpLibrary();
    set({ progress: 1 });
    const done = `“${title}” is ready`;
    if (AppState.currentState === 'active') {
      toast(done, 'sparkles', { label: 'Open', onPress: () => router.push(`/remix/${trackId}`) });
    } else
      studio.notify(
        done,
        tracks.length === 1 ? 'Re-arranged by musica' : `${tracks.length} songs, mixed by musica`,
      );
    return trackId;
  } catch (e) {
    if (e instanceof Cancelled || cancelled) return null;
    throw e;
  } finally {
    if (outFile?.exists) outFile.delete();
    set({ running: false, stage: null });
  }
}
