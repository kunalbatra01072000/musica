import type { ByteSource } from '../lib/bytes';
import {
  findTrackByHash,
  insertTrack,
  isNoAlbum,
  type OriginalTags,
  type Palette,
  setAlbumArtwork,
  setTrackGenres,
  UNKNOWN_ALBUM,
  UNKNOWN_ARTIST,
  upsertAlbum,
  upsertArtist,
  usableAlbumArtist,
} from '../db/repos/library';
import { setLyrics } from '../db/repos/lyrics';
import { loudnessFromReplayGain } from '../player/loudness';
import type { Db } from '../db/types';
import { emptyTags, extOf, formatFromName, readTags, type RawTags } from '../tags';
import { audioProblem } from '../tags/validate';

export interface ImportItem {
  uri: string;
  name: string;
}

export type ImportOutcome =
  | { status: 'added'; trackId: number; albumId: number }
  | { status: 'duplicate'; trackId: number }
  | { status: 'unsupported' }
  /** Not audio (or damaged beyond playing), though named like an audio file. */
  | { status: 'invalid'; reason: string }
  | { status: 'failed'; error: string };

/** Platform services the pipeline needs; swapped for fakes in tests. */
export interface ImportEnv {
  db: Db;
  /** Copies the picked/shared file into a private staging area. */
  stage(item: ImportItem): Promise<{ uri: string; size: number }>;
  hash(uri: string): Promise<string>;
  open(uri: string): Promise<ByteSource & { close(): void }>;
  /** Moves a staged file into the library; returns its path relative to the documents dir. */
  commit(stagedUri: string, ext: string): Promise<string>;
  /** Deletes a staged or committed file (best effort). */
  discard(uri: string): void;
  saveArtwork(data: Uint8Array, mime: string): Promise<{ path: string; palette: Palette | null }>;
  now(): number;
}

/** Derives metadata from a filename like "03 - Artist - Title.mp3" when tags are missing. */
export function metaFromFilename(name: string): { title: string; artist?: string; trackNo?: number } {
  let s = name.replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim();
  let trackNo: number | undefined;
  const num = s.match(/^(\d{1,3})\s*(?:[-.)]\s*|\s+)(.+)$/);
  if (num) {
    trackNo = parseInt(num[1]!, 10);
    s = num[2]!;
  }
  const parts = s.split(/\s+[-–—]\s+/);
  if (parts.length >= 2) return { artist: parts[0]!.trim(), title: parts.slice(1).join(' - ').trim(), trackNo };
  return { title: s || name, trackNo };
}

export function resolveMetadata(tags: RawTags, name: string): OriginalTags {
  const fromName = metaFromFilename(name);
  // No artist tag: the album artist (unless it's "Various Artists"), then the file name.
  const artist =
    tags.artist ??
    (usableAlbumArtist(tags.albumArtist) ? tags.albumArtist : undefined) ??
    fromName.artist ??
    UNKNOWN_ARTIST;
  return {
    title: tags.title ?? fromName.title,
    artist,
    album: tags.album ?? UNKNOWN_ALBUM,
    albumArtist: tags.albumArtist ?? artist,
    genres: tags.genres,
    trackNo: tags.trackNo ?? (tags.title ? null : fromName.trackNo ?? null),
    discNo: tags.discNo ?? null,
    year: tags.year ?? null,
    composer: tags.composer ?? null,
  };
}

export async function importOne(env: ImportEnv, item: ImportItem): Promise<ImportOutcome> {
  const hint = formatFromName(item.name);
  if (!hint) return { status: 'unsupported' };

  let staged: { uri: string; size: number } | undefined;
  let committed: string | undefined;
  try {
    staged = await env.stage(item);
    const hash = await env.hash(staged.uri);
    const existing = await findTrackByHash(env.db, hash);
    if (existing) {
      env.discard(staged.uri);
      return { status: 'duplicate', trackId: existing };
    }

    const src = await env.open(staged.uri);
    let parsed: Awaited<ReturnType<typeof readTags>>;
    let problem: string | null;
    try {
      // Only the audio itself is checked: broken tags still import.
      problem = await audioProblem(src, hint);
      parsed = problem ? { tags: emptyTags() } : await readTags(src, hint);
    } finally {
      src.close();
    }
    if (problem) {
      env.discard(staged.uri);
      return { status: 'invalid', reason: problem };
    }
    const { tags } = parsed;
    const format = parsed.format ?? hint;
    const meta = resolveMetadata(tags, item.name);
    committed = await env.commit(staged.uri, extOf(item.name) || format);
    const now = env.now();

    const { trackId, albumId, needsArtwork } = await env.db.tx(async () => {
      const artistId = await upsertArtist(env.db, meta.artist);
      // A song without an album is a single: its own release, named after it (never shared with
      // another song of the same title).
      const single = isNoAlbum(tags.album);
      const album = await upsertAlbum(env.db, {
        title: single ? meta.title : meta.album,
        albumArtist: meta.albumArtist,
        year: meta.year ?? undefined,
        addedAt: now,
        own: single,
      });
      const id = await insertTrack(env.db, {
        filePath: committed!,
        fileHash: hash,
        originalName: item.name,
        format,
        size: staged!.size,
        duration: tags.duration ?? 0,
        bitrate: tags.bitrate,
        sampleRate: tags.sampleRate,
        title: meta.title,
        artistId,
        albumId: album.id,
        trackNo: meta.trackNo ?? undefined,
        discNo: meta.discNo ?? undefined,
        year: meta.year ?? undefined,
        composer: meta.composer ?? undefined,
        addedAt: now,
        originalTags: meta,
        loudness:
          tags.replayGain?.track != null ? loudnessFromReplayGain(tags.replayGain.track) : null,
        albumLoudness:
          tags.replayGain?.album != null ? loudnessFromReplayGain(tags.replayGain.album) : null,
      });
      await setTrackGenres(env.db, id, meta.genres);
      if (tags.lyrics) await setLyrics(env.db, id, 'embedded', tags.lyrics);
      return { trackId: id, albumId: album.id, needsArtwork: !album.artwork };
    });

    if (needsArtwork && tags.picture) {
      try {
        const art = await env.saveArtwork(tags.picture.data, tags.picture.mime);
        await setAlbumArtwork(env.db, albumId, art.path, art.palette, true);
      } catch {
        // Artwork is optional; keep the track.
      }
    }
    return { status: 'added', trackId, albumId };
  } catch (e) {
    if (committed) env.discard(committed);
    else if (staged) env.discard(staged.uri);
    return { status: 'failed', error: (e as Error).message ?? String(e) };
  }
}
