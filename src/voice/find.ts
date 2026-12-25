import { listTracksFor } from '../auto/tree';
import { openDb } from '../db/client';
import { getTracksByIds, type TrackRow } from '../db/repos/library';
import { moodById } from '../mood/moods';
import { collectionFromKey, genreCollection } from '../playlists/collections';
import { pause, playTracks } from '../player/engine';
import { currentTrack, usePlayer } from '../player/store';
import { aliasFor, learnAlias } from './aliases';
import type { PlayKind, Subject } from './grammar';
import { decide, type Entity, rank, voiceIndex } from './resolve';
import type { VoiceOption, VoiceResult } from './store';

/** What a voice command did (or needs before it can): shown on the card. */
export type Outcome =
  | { kind: 'done'; result: VoiceResult }
  | { kind: 'choose'; prompt: string; options: VoiceOption[] }
  | {
      kind: 'confirm';
      title: string;
      message?: string;
      confirm: string;
      icon: VoiceResult['icon'];
      destructive?: boolean;
      run: () => Promise<Outcome>;
    }
  | { kind: 'error'; message: string };

export const done = (result: VoiceResult): Outcome => ({ kind: 'done', result });
export const fail = (message: string): Outcome => ({ kind: 'error', message });
export const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

export const ICONS: Record<Entity['kind'], VoiceResult['icon']> = {
  song: 'musical-note',
  remix: 'color-wand',
  album: 'disc',
  artist: 'person',
  playlist: 'list',
  genre: 'pricetag',
};

const join = (...parts: (string | number | null | undefined)[]) =>
  parts.filter((p) => p !== null && p !== undefined && p !== '').join(' · ') || null;

/** A line under a name; songs and albums show their album and year, so two "Solo"s differ. */
export const describe = (
  e: Pick<Entity, 'kind' | 'artist'> & Partial<Pick<Entity, 'album' | 'year'>>,
) =>
  ({
    song: join(e.artist, e.album, e.year),
    remix: 'Remix',
    album: join('Album', e.artist, e.year),
    artist: 'Artist',
    playlist: 'Playlist',
    genre: 'Genre',
  })[e.kind] ?? null;

/** Songs an entity plays, with a name for "Playing from". */
export async function tracksOf(
  e: Pick<Entity, 'kind' | 'id' | 'name'>,
): Promise<{ tracks: TrackRow[]; name: string }> {
  const db = await openDb();
  switch (e.kind) {
    case 'song':
    case 'remix':
      return { tracks: await getTracksByIds(db, [e.id]), name: e.name };
    case 'album':
      return listTracksFor(db, `album:${e.id}`);
    case 'artist':
      return listTracksFor(db, `artist:${e.id}`);
    case 'playlist':
      return listTracksFor(db, `pl:${e.id}`);
    case 'genre':
      return listTracksFor(db, `col:${genreCollection(e.name).key}`);
  }
}

export interface Query {
  query: string;
  kinds: PlayKind[] | 'any';
  by?: string;
  whole?: string;
}

/** Undo for anything that replaces the queue: the old queue, song and position come back. */
export function snapshotUndo(): (() => void) | undefined {
  const s = usePlayer.getState();
  if (!s.queue.length) return undefined;
  const { queue, index, position, playing, context } = s;
  return () => {
    void playTracks(queue, index, { shuffle: false, context, position }).then(() => {
      if (!playing) void pause();
    });
  };
}

/**
 * Finds a name in the library and hands it to `then`: the kinds asked for first, then the whole
 * phrase ("Stand by Me" isn't "Stand" by "Me"), then any kind. Close names ask which one; the
 * choice runs `use` later and reports through `after`.
 */
export async function pickEntity(
  q: Query,
  then: (e: Entity) => Promise<Outcome>,
  after: (o: Outcome) => void,
  opts: { sure?: number; accept?: (e: Entity) => boolean; anyKind?: boolean } = {},
): Promise<Outcome> {
  const index = await voiceIndex(await openDb());
  const tries: [string, Query['kinds'], string | undefined][] = [[q.query, q.kinds, q.by]];
  const anyKind = opts.anyKind ?? true;
  // A name picked from "Which one?" before goes straight to that choice.
  const learned = q.by ? null : await aliasFor(q.query);
  if (learned) {
    const e = index.entities.find((x) => x.kind === learned.kind && x.id === learned.id);
    const kindOk = q.kinds === 'any' || q.kinds.includes(learned.kind);
    if (e && kindOk && (!opts.accept || opts.accept(e))) return then(e);
  }
  if (q.whole) tries.push([q.whole, anyKind ? 'any' : q.kinds, undefined]);
  if (q.kinds !== 'any' && anyKind) tries.push([q.query, 'any', undefined]);
  for (const [text, kinds, by] of tries) {
    let cands = rank(index, text, kinds, by, 12);
    if (opts.accept) cands = cands.filter((c) => opts.accept!(c.entity));
    const d = decide(cands, opts.sure);
    if (d.kind === 'match') return then(d.entity);
    if (d.kind === 'choose')
      return {
        kind: 'choose',
        prompt: `Which “${text}”?`,
        options: d.options.map((c) => ({
          title: c.entity.name,
          subtitle: describe(c.entity),
          icon: ICONS[c.entity.kind],
          run: async () => {
            void learnAlias(q.query, c.entity).catch(() => undefined);
            after(await then(c.entity));
          },
        })),
      };
  }
  return fail(`Couldn’t find “${q.whole ?? q.query}” in your library`);
}

/** Songs a command acts on, what they are, and (when it's one thing) which library item. */
export interface Target {
  tracks: TrackRow[];
  name: string;
  /** "Playing from" for queues built from it. */
  context: string;
  entity: { kind: PlayKind; id: number; name: string; artist?: string | null } | null;
  /** A special mix or mood (no single library item). */
  collection?: string;
  artwork: string | null;
}

const artworkOf = (tracks: TrackRow[]) => tracks.find((t) => t.artwork)?.artwork ?? null;

/** Resolves a subject ("this", "this album", "my loved songs", "Divide") to songs. */
export async function resolveTarget(
  s: Subject,
  then: (t: Target) => Promise<Outcome>,
  after: (o: Outcome) => void,
  opts: { accept?: (e: Entity) => boolean; anyKind?: boolean } = {},
): Promise<Outcome> {
  const player = usePlayer.getState();
  const now = currentTrack(player);
  if ('this' in s) {
    if (s.this === 'queue') {
      if (!player.queue.length) return fail('Nothing is playing');
      const tracks = player.queue;
      return then({
        tracks,
        name: player.context ?? 'The queue',
        context: player.context ?? 'The queue',
        entity: null,
        artwork: artworkOf(tracks),
      });
    }
    if (!now) return fail('Nothing is playing');
    if (s.this === 'song')
      return then({
        tracks: [now],
        name: now.title,
        context: now.title,
        entity: { kind: 'song', id: now.id, name: now.title, artist: now.artist },
        artwork: now.artwork,
      });
    const db = await openDb();
    if (s.this === 'album') {
      if (!now.albumId) return fail(`“${now.title}” isn’t on an album`);
      const { tracks, name } = await listTracksFor(db, `album:${now.albumId}`);
      return then({
        tracks,
        name,
        context: name,
        entity: { kind: 'album', id: now.albumId, name, artist: now.albumArtist },
        artwork: artworkOf(tracks),
      });
    }
    if (!now.artistId) return fail(`No artist for “${now.title}”`);
    const { tracks, name } = await listTracksFor(db, `artist:${now.artistId}`);
    return then({
      tracks,
      name,
      context: name,
      entity: { kind: 'artist', id: now.artistId, name },
      artwork: artworkOf(tracks),
    });
  }
  if ('collection' in s || 'mood' in s) {
    const key = 'mood' in s ? `mood-${s.mood}` : s.collection;
    const c = collectionFromKey(key);
    const { tracks, name } = await listTracksFor(await openDb(), `col:${key}`);
    const title = 'mood' in s ? (moodById(s.mood)?.title ?? name) : (c?.title ?? name);
    if (!tracks.length) return fail(`No songs in “${title}” yet`);
    return then({
      tracks,
      name: title,
      context: name,
      entity: null,
      collection: key,
      artwork: artworkOf(tracks),
    });
  }
  return pickEntity(
    s,
    async (e) => {
      const { tracks, name } = await tracksOf(e);
      if (!tracks.length) return fail(`“${e.name}” has no songs`);
      return then({ tracks, name: e.name, context: name, entity: e, artwork: artworkOf(tracks) });
    },
    after,
    opts,
  );
}
