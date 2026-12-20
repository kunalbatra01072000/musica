import {
  albumTracks,
  artistTracks,
  getAlbum,
  getArtist,
  getTrack,
  listAlbums,
  listArtists,
  listTracks,
  search,
  type TrackRow,
} from '../db/repos/library';
import { getPlaylist, listPlaylists, playlistTracks } from '../db/repos/playlists';
import type { Db } from '../db/types';
import { moodFromText } from '../mood/moods';
import { collectionFromKey, collectionTracks, listCollections, listMoods } from '../playlists/collections';

/** Item shape consumed by modules/musica-auto (Items.kt). */
export interface AutoItem {
  id: string;
  title: string;
  subtitle?: string | null;
  artwork?: string | null;
  browsable: boolean;
  playable: boolean;
  type: 'folder' | 'album' | 'artist' | 'playlist' | 'track';
  group?: string;
  childStyle?: 'list' | 'grid';
}

/**
 * Media IDs:
 *  - lists:  `shuffle`, `album:<id>`, `artist:<id>`, `pl:<id>`, `col:<key>`, `search:<query>`
 *  - tracks: `<list>|<index>|<trackId>` → play the list starting at that track
 */
const SEP = '|';

export function trackChildId(list: string, index: number, trackId: number) {
  return `${list}${SEP}${index}${SEP}${trackId}`;
}

export function parseId(id: string): { list: string; index?: number; trackId?: number } {
  const parts = id.split(SEP);
  if (parts.length >= 3) {
    const trackId = Number(parts[parts.length - 1]);
    const index = Number(parts[parts.length - 2]);
    if (Number.isInteger(trackId) && Number.isInteger(index)) {
      return { list: parts.slice(0, -2).join(SEP), index, trackId };
    }
  }
  return { list: id };
}

const num = (s: string) => {
  const n = Number(s);
  return Number.isInteger(n) ? n : -1;
};

const trackItem = (list: string, t: TrackRow, i: number): AutoItem => ({
  id: trackChildId(list, i, t.id),
  title: t.title,
  subtitle: t.artist,
  artwork: t.artwork,
  browsable: false,
  playable: true,
  type: 'track',
});

const firstCover = (tracks: TrackRow[]) => tracks.find((t) => t.artwork)?.artwork ?? null;

/** Tracks a list ID plays, in playback order, plus a display name. */
export async function listTracksFor(
  db: Db,
  list: string,
  now = Date.now(),
): Promise<{ tracks: TrackRow[]; name: string; shuffle?: boolean }> {
  const colon = list.indexOf(':');
  const kind = colon < 0 ? list : list.slice(0, colon);
  const arg = colon < 0 ? '' : list.slice(colon + 1);
  switch (kind) {
    case 'shuffle':
      return { tracks: await listTracks(db, 'title'), name: 'All songs', shuffle: true };
    case 'album': {
      const a = await getAlbum(db, num(arg));
      return { tracks: a ? await albumTracks(db, a.id) : [], name: a?.title ?? '' };
    }
    case 'artist': {
      const a = await getArtist(db, num(arg));
      return { tracks: a ? await artistTracks(db, a.id) : [], name: a?.name ?? '' };
    }
    case 'pl': {
      const p = await getPlaylist(db, num(arg));
      return { tracks: p ? await playlistTracks(db, p) : [], name: p?.name ?? '' };
    }
    case 'col': {
      const c = collectionFromKey(arg);
      return { tracks: c ? await collectionTracks(db, c, now) : [], name: c?.title ?? '' };
    }
    case 'search':
      return { tracks: (await search(db, arg, 50)).tracks, name: `“${arg}”` };
  }
  return { tracks: [], name: '' };
}

/** Children of a browse node (the root tabs themselves are defined natively). */
export async function childrenOf(db: Db, parentId: string, now = Date.now()): Promise<AutoItem[]> {
  switch (parentId) {
    case 'home': {
      const count = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM tracks'))?.n ?? 0;
      if (!count) return [];
      const cols = await listCollections(db, now);
      const moods = await listMoods(db, now);
      const added = (await listAlbums(db, 'addedAt')).slice(0, 12);
      return [
        {
          id: 'shuffle',
          title: 'Shuffle all',
          subtitle: `${count} songs`,
          browsable: false,
          playable: true,
          type: 'playlist',
        },
        ...moods.map<AutoItem>((c) => ({
          id: `col:${c.key}`,
          title: c.title,
          subtitle: `${c.subtitle} · ${c.count}`,
          artwork: c.covers[0] ?? null,
          browsable: true,
          playable: true,
          type: 'playlist',
          group: 'Moods',
          childStyle: 'list',
        })),
        ...cols.map<AutoItem>((c) => ({
          id: `col:${c.key}`,
          title: c.title,
          subtitle: `${c.subtitle} · ${c.count}`,
          artwork: c.covers[0] ?? null,
          browsable: true,
          playable: true,
          type: 'playlist',
          group: 'For you',
          childStyle: 'list',
        })),
        ...added.map<AutoItem>((a) => ({
          id: `album:${a.id}`,
          title: a.title,
          subtitle: a.albumArtist,
          artwork: a.artwork,
          browsable: true,
          playable: true,
          type: 'album',
          group: 'Recently added',
          childStyle: 'list',
        })),
      ];
    }
    case 'playlists':
      return (await listPlaylists(db)).map((p) => ({
        id: `pl:${p.id}`,
        title: p.name,
        subtitle: `${p.type === 'smart' ? 'Smart · ' : ''}${p.trackCount} songs`,
        artwork: p.covers[0] ?? null,
        browsable: true,
        playable: true,
        type: 'playlist',
        childStyle: 'list',
      }));
    case 'albums':
      return (await listAlbums(db, 'title')).map((a) => ({
        id: `album:${a.id}`,
        title: a.title,
        subtitle: a.albumArtist,
        artwork: a.artwork,
        browsable: true,
        playable: true,
        type: 'album',
        childStyle: 'list',
      }));
    case 'artists':
      return (await listArtists(db)).map((a) => ({
        id: `artist:${a.id}`,
        title: a.name,
        subtitle: `${a.trackCount} songs`,
        artwork: a.artwork,
        browsable: true,
        playable: true,
        type: 'artist',
        childStyle: 'list',
      }));
  }
  const { list, index } = parseId(parentId);
  if (index !== undefined) return [];
  const { tracks } = await listTracksFor(db, list, now);
  return tracks.map((t, i) => trackItem(list, t, i));
}

/** Describes a single media ID. */
export async function itemFor(db: Db, id: string, now = Date.now()): Promise<AutoItem | null> {
  const { list, index, trackId } = parseId(id);
  const { tracks, name } = await listTracksFor(db, list, now);
  if (index !== undefined) {
    const t = tracks[index]?.id === trackId ? tracks[index] : tracks.find((x) => x.id === trackId);
    return t ? trackItem(list, t, index) : null;
  }
  if (!name) return null;
  return {
    id,
    title: name,
    artwork: firstCover(tracks),
    browsable: list !== 'shuffle',
    playable: true,
    type: list.startsWith('album:') ? 'album' : list.startsWith('artist:') ? 'artist' : 'playlist',
  };
}

/** Search results for the car: songs first, then albums and artists. */
export async function searchItems(db: Db, query: string): Promise<AutoItem[]> {
  const q = query.trim();
  if (!q) return [];
  const r = await search(db, q, 30);
  const list = `search:${q}`;
  return [
    ...r.tracks.map((t, i) => trackItem(list, t, i)),
    ...r.albums.map<AutoItem>((a) => ({
      id: `album:${a.id}`,
      title: a.title,
      subtitle: a.albumArtist,
      artwork: a.artwork,
      browsable: true,
      playable: true,
      type: 'album',
    })),
    ...r.artists.map<AutoItem>((a) => ({
      id: `artist:${a.id}`,
      title: a.name,
      artwork: a.artwork,
      browsable: true,
      playable: true,
      type: 'artist',
    })),
  ];
}

export interface PlayRequest {
  tracks: TrackRow[];
  index: number;
  shuffle: boolean;
  context: string;
}

/** Resolves what to play for a media ID. */
export async function resolvePlay(
  db: Db,
  id: string,
  now = Date.now(),
): Promise<PlayRequest | null> {
  const { list, index, trackId } = parseId(id);
  const { tracks, name, shuffle } = await listTracksFor(db, list, now);
  if (!tracks.length) return null;
  let start = 0;
  if (index !== undefined) {
    start =
      tracks[index]?.id === trackId
        ? index
        : Math.max(
            0,
            tracks.findIndex((t) => t.id === trackId),
          );
  }
  return { tracks, index: start, shuffle: !!shuffle && index === undefined, context: name };
}

/** Siri (plugins/ios/MusicaSiri.swift): a list ID or song:<trackId>, or a spoken search. */
export async function resolveSiri(
  db: Db,
  cmd: { action?: string; id?: string; query?: string },
): Promise<PlayRequest | null> {
  if (cmd.action === 'search') return resolveVoice(db, cmd.query ?? '');
  const id = cmd.id ?? 'shuffle';
  if (id.startsWith('song:')) {
    // A song plays within its album, starting from that song.
    const t = await getTrack(db, num(id.slice(5)));
    if (!t) return null;
    const album = t.albumId ? await albumTracks(db, t.albumId) : [];
    const index = album.findIndex((x) => x.id === t.id);
    return index >= 0
      ? { tracks: album, index, shuffle: false, context: t.album ?? t.title }
      : { tracks: [t], index: 0, shuffle: false, context: t.title };
  }
  return resolvePlay(db, id).then((p) => (p && id.startsWith('col:mood-') ? { ...p, shuffle: true } : p));
}

/**
 * Voice search ("play X"): exact album/artist/song, then a mood ("something happy", "sad songs"),
 * else matching songs; empty query → shuffle all.
 */
export async function resolveVoice(db: Db, query: string): Promise<PlayRequest | null> {
  const q = query.trim();
  if (!q) return resolvePlay(db, 'shuffle');
  const r = await search(db, q, 50);
  const same = (s: string) => s.toLowerCase() === q.toLowerCase();
  if (r.albums[0] && same(r.albums[0].title)) return resolvePlay(db, `album:${r.albums[0].id}`);
  if (r.artists[0] && same(r.artists[0].name)) return resolvePlay(db, `artist:${r.artists[0].id}`);
  const exact = r.tracks.findIndex((t) => same(t.title));
  if (exact >= 0) return { tracks: r.tracks, index: exact, shuffle: false, context: `“${q}”` };
  const mood = moodFromText(q, true);
  if (mood) {
    const p = await resolvePlay(db, `col:mood-${mood.id}`);
    if (p) return { ...p, shuffle: true };
  }
  if (r.tracks.length) return { tracks: r.tracks, index: 0, shuffle: false, context: `“${q}”` };
  if (r.albums[0]) return resolvePlay(db, `album:${r.albums[0].id}`);
  if (r.artists[0]) return resolvePlay(db, `artist:${r.artists[0].id}`);
  return null;
}
