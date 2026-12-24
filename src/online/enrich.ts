import { create } from 'zustand';

import { openDb } from '../db/client';
import { autoApplyGenres, clearDetectedGenres, redetectGenres, refreshSuggestions } from '../db/repos/analysis';
import { normKey, UNKNOWN_ALBUM, UNKNOWN_ARTIST } from '../db/repos/library';
import {
  addGenresIfMissing,
  type EnrichCandidate,
  forgetLookups,
  forgetNotFound,
  lookupProgress,
  type OnlineFacts,
  pendingLookups,
  saveLookup,
  saveOnlineMood,
} from '../db/repos/online';
import { setAlbumYearIfMissing } from '../db/repos/remix';
import { getSetting, setSetting } from '../db/repos/settings';
import { bumpLibrary, bumpLibrarySoon } from '../store/library';
import {
  albumFacts,
  artistGenres,
  audioFeatures,
  featuresToMood,
  findReccoTrack,
  itunesGenre,
} from './facts';
import { loadOnline, useOnline } from './settings';

/**
 * Fills in what songs are missing from free online services, in the background, so the phone
 * doesn't have to listen to work it out: mood (from ReccoBeats audio features), genre (MusicBrainz,
 * else iTunes) and the album's year. Only empty fields are filled and tags are never changed.
 * Runs while internet lookups are on, one song at a time; songs no service knows are left to the
 * on-device analysis.
 */

interface EnrichState {
  /** "Fill in missing info" (on by default once internet lookups are on). */
  enabled: boolean;
  running: boolean;
  found: number;
  done: number;
  total: number;
}

export const useEnrich = create<EnrichState>(() => ({
  enabled: true,
  running: false,
  found: 0,
  done: 0,
  total: 0,
}));

const DAY = 24 * 3600 * 1000;
let loop: Promise<void> | null = null;
let stopRequested = false;

/** Genres found online come before on-device guesses while lookups can still fill them. */
export const onlineGenresFirst = () => useOnline.getState().enabled && useEnrich.getState().enabled;

export async function refreshEnrich(): Promise<void> {
  const db = await openDb();
  const enabled = await getSetting(db, 'online.enrich', true);
  useEnrich.setState({ enabled, ...(await lookupProgress(db)) });
}

export async function setEnrich(on: boolean): Promise<void> {
  useEnrich.setState({ enabled: on });
  await setSetting(await openDb(), 'online.enrich', on);
  if (on) startEnrich();
  else stopEnrich();
}

export function stopEnrich(): void {
  stopRequested = true;
}

/** Looks again for the songs nothing was found for (services keep adding music). */
export async function lookUpAgain(): Promise<number> {
  const n = await forgetNotFound(await openDb());
  await refreshEnrich();
  startEnrich();
  return n;
}

/**
 * Redo genres & moods: removes genres musica added, then (with internet lookups and Fill in
 * missing info on) looks every song up again: online genres and moods first, the phone's guesses
 * for songs the services don't know. Otherwise detection on the phone tags songs again.
 * Returns 'online' when the lookups were restarted, else how many songs got a genre.
 */
export async function redoGenresAndMoods(): Promise<'online' | number> {
  const db = await openDb();
  if (!onlineGenresFirst() || !(await loadOnline())) return redetectGenres(db);
  stopEnrich();
  while (loop) await new Promise((r) => setTimeout(r, 100));
  await clearDetectedGenres(db);
  await forgetLookups(db);
  await refreshSuggestions(db);
  await refreshEnrich();
  startEnrich();
  return 'online';
}

/** Starts (or keeps running) the background lookups when they're allowed. */
export function startEnrich(): void {
  if (loop) return;
  stopRequested = false;
  loop = (async () => {
    try {
      await refreshEnrich();
      if (!(await loadOnline()) || !useEnrich.getState().enabled) return;
      useEnrich.setState({ running: true });
      const db = await openDb();
      const caches: Caches = { albums: new Map(), artists: new Map() };
      let sinceBump = 0;
      for (;;) {
        const batch = await pendingLookups(db, Date.now() - DAY, Date.now() - 30 * DAY, 25);
        if (!batch.length) break;
        for (const c of batch) {
          if (stopRequested || !useOnline.getState().enabled) return;
          await enrichOne(c, caches);
          useEnrich.setState(await lookupProgress(db));
          if (++sinceBump >= 5) {
            sinceBump = 0;
            bumpLibrarySoon();
          }
        }
      }
    } finally {
      loop = null;
      useEnrich.setState({ running: false });
      bumpLibrary();
    }
  })().catch(() => {});
}

interface Caches {
  albums: Map<string, Promise<{ genres: string[]; year: number | null }>>;
  artists: Map<string, Promise<string[]>>;
  /** MusicBrainz answered "busy": it's skipped until then (genres come from iTunes meanwhile). */
  mbBusyUntil?: number;
}

const MB_PAUSE = 10 * 60 * 1000;
const busy = (e: unknown) => /HTTP 50[23]/.test((e as Error)?.message ?? '');

const known = (s: string | null | undefined, unknown: string) => (s && s !== unknown ? s : null);

/** Looks one song up and fills in what it's missing. Exported for tests. */
export async function lookUpSong(
  c: EnrichCandidate,
  caches: Caches,
  fetchImpl?: typeof fetch,
): Promise<{ facts: OnlineFacts; albumYear: number | null }> {
  const artist = known(c.artist, UNKNOWN_ARTIST) ?? known(c.albumArtist, UNKNOWN_ARTIST);
  const album = known(c.album, UNKNOWN_ALBUM);
  // Without an artist a name search finds the wrong song too often.
  if (!artist) return { facts: { status: 'none' }, albumYear: null };
  let failed = false;
  const facts: OnlineFacts = { status: 'none' };

  try {
    const t = await findReccoTrack({ title: c.title, artist, duration: c.duration }, fetchImpl);
    if (t) {
      const f = await audioFeatures(t.id, fetchImpl);
      facts.reccoId = t.id;
      facts.isrc = t.isrc;
      facts.popularity = t.popularity ?? null;
      if (f)
        facts.features = {
          energy: f.energy,
          danceability: f.danceability,
          valence: f.valence,
          acousticness: f.acousticness,
          instrumentalness: f.instrumentalness,
          speechiness: f.speechiness,
          liveness: f.liveness,
          loudness: f.loudness,
          tempo: f.tempo,
          key: f.key,
          mode: f.mode,
        };
    }
  } catch {
    failed = true;
  }

  let albumYear: number | null = null;
  const mbUp = Date.now() >= (caches.mbBusyUntil ?? 0);
  const needAlbum = mbUp && !!album && (!c.hasGenre || c.year === null);
  try {
    if (needAlbum) {
      const key = `${normKey(album!)}\u0001${normKey(c.albumArtist ?? artist)}`;
      let p = caches.albums.get(key);
      if (!p) {
        p = albumFacts(album!, c.albumArtist ?? artist, fetchImpl);
        caches.albums.set(key, p);
        // A failed lookup isn't remembered, so the next song of the album tries again.
        p.catch(() => caches.albums.delete(key));
      }
      const a = await p;
      albumYear = a.year;
      if (!c.hasGenre && a.genres.length) {
        facts.genres = a.genres;
        facts.genreSource = 'musicbrainz';
      }
    }
    if (mbUp && !c.hasGenre && !facts.genres?.length) {
      const key = normKey(artist);
      let p = caches.artists.get(key);
      if (!p) {
        p = artistGenres(artist, fetchImpl);
        caches.artists.set(key, p);
        p.catch(() => caches.artists.delete(key));
      }
      const g = await p;
      if (g.length) {
        facts.genres = g;
        facts.genreSource = 'musicbrainz';
      }
    }
  } catch (e) {
    failed = true;
    if (busy(e)) caches.mbBusyUntil = Date.now() + MB_PAUSE;
  }
  if (!c.hasGenre && !facts.genres?.length) {
    try {
      const g = await itunesGenre(c.title, artist, fetchImpl);
      if (g) {
        facts.genres = [g];
        facts.genreSource = 'itunes';
      }
    } catch {
      failed = true;
    }
  }

  const found = !!facts.features || !!facts.genres?.length || albumYear !== null;
  // What was found counts even when another service failed (a busy MusicBrainz shouldn't hold
  // everything back); with nothing found, a failure is tried again later.
  facts.status = found ? 'found' : failed ? 'error' : 'none';
  return { facts, albumYear };
}

async function enrichOne(c: EnrichCandidate, caches: Caches): Promise<void> {
  const db = await openDb();
  const { facts, albumYear } = await lookUpSong(c, caches);
  await db.tx(async () => {
    await saveLookup(db, c.id, facts);
    if (facts.features) await saveOnlineMood(db, c.id, featuresToMood(facts.features));
    if (facts.genres?.length) await addGenresIfMissing(db, c.id, facts.genres);
    if (albumYear !== null && c.albumId !== null && c.year === null)
      await setAlbumYearIfMissing(db, c.albumId, albumYear);
  });
  // Nothing online: an on-device guess (when the song was analysed) can fill the genre now.
  if (!facts.genres?.length && facts.status !== 'error' && (await getSetting(db, 'ml.autoGenres', true)))
    await autoApplyGenres(db, [c.id]);
}
