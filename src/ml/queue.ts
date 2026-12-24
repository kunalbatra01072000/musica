import { AppState } from 'react-native';
import { create } from 'zustand';

import { openDb } from '../db/client';
import {
  addSuggestions,
  analysisProgress,
  autoApplyGenres,
  saveAnalysis,
  saveMood,
  unanalyzedIds,
  wasAnalyzed,
} from '../db/repos/analysis';
import { getTracksByIds } from '../db/repos/library';
import { getSetting, setSetting } from '../db/repos/settings';
import { onlineGenresFirst } from '../online/enrich';
import { heavyJobBusy } from '../lib/heavyJobs';
import { bumpLibrary, bumpLibrarySoon } from '../store/library';
import { toast } from '../store/toast';
import { analysisAvailable, analyzeTrack, ModelUnavailableError } from './analyzer';

interface AnalysisState {
  running: boolean;
  /** Tracks analysed with the current model / all music tracks. */
  done: number;
  /** Tracks that couldn't be decoded; retried when the user presses Start. */
  failed: number;
  total: number;
  current: string | null;
  /** True once the user has turned analysis on (new imports are then analysed too). */
  auto: boolean;
  /** Songs without a genre get their strongest detected genre automatically. */
  autoGenres: boolean;
  /** Genres added automatically in this session (shown in Settings). */
  genresAdded: number;
}

export const useAnalysis = create<AnalysisState>(() => ({
  running: false,
  done: 0,
  failed: 0,
  total: 0,
  current: null,
  auto: false,
  autoGenres: true,
  genresAdded: 0,
}));

let stopRequested = false;
let loop: Promise<void> | null = null;

export async function refreshAnalysisProgress(): Promise<void> {
  const db = await openDb();
  const p = await analysisProgress(db);
  const auto = await getSetting(db, 'ml.auto', false);
  const autoGenres = await getSetting(db, 'ml.autoGenres', true);
  useAnalysis.setState({ ...p, auto, autoGenres });
}

/** Turns automatic genres on or off; turning it on also tags songs analysed earlier. */
export async function setAutoGenres(on: boolean): Promise<void> {
  useAnalysis.setState({ autoGenres: on });
  const db = await openDb();
  await setSetting(db, 'ml.autoGenres', on);
  if (!on) return;
  const n = await autoApplyGenres(db, undefined, onlineGenresFirst());
  if (n) {
    useAnalysis.setState((s) => ({ genresAdded: s.genresAdded + n }));
    bumpLibrary();
    toast(`Added genres to ${n} song${n > 1 ? 's' : ''}`, 'pricetags');
  }
}

/**
 * Analyses every unanalysed track, one at a time, while the app is in the foreground.
 * `retryFailed` (a user-initiated start) also retries tracks that failed in earlier runs.
 */
export function startAnalysis(retryFailed = false): void {
  if (!analysisAvailable() || loop) return;
  const retryBefore = retryFailed ? Date.now() : 0;
  stopRequested = false;
  useAnalysis.setState({ running: true, auto: true });
  loop = (async () => {
    const db = await openDb();
    await setSetting(db, 'ml.auto', true);
    // Songs analysed before automatic genres existed (or while it was off).
    if (await getSetting(db, 'ml.autoGenres', true)) {
      const n = await autoApplyGenres(db, undefined, onlineGenresFirst());
      if (n) useAnalysis.setState((s) => ({ genresAdded: s.genresAdded + n }));
    }
    let sinceBump = 0;
    try {
      while (!stopRequested) {
        // Foreground only, and not while Studio, a transcription or a remix needs the CPU.
        if (AppState.currentState !== 'active' || heavyJobBusy()) {
          await new Promise((r) => setTimeout(r, 2000));
          continue;
        }
        const [id] = await unanalyzedIds(db, 1, retryBefore);
        if (id === undefined) break;
        const [t] = await getTracksByIds(db, [id]);
        if (!t) break;
        useAnalysis.setState({ current: t.title });
        // Analysed before moods existed: only the mood is new, genres were handled then.
        const moodOnly = await wasAnalyzed(db, id);
        try {
          const r = await analyzeTrack(t);
          await saveAnalysis(db, id, r);
          if (!moodOnly && r.suggestions.length) {
            await addSuggestions(db, id, r.suggestions);
            if (useAnalysis.getState().autoGenres && (await autoApplyGenres(db, [id], onlineGenresFirst())))
              useAnalysis.setState((s) => ({ genresAdded: s.genresAdded + 1 }));
          }
        } catch (e) {
          if (e instanceof ModelUnavailableError) {
            // Don't retry (and fail) on every launch; the user can start it again in Settings.
            await setSetting(db, 'ml.auto', false);
            useAnalysis.setState({ auto: false });
            toast(`Genre and mood detection is unavailable: ${e.message}`, 'alert-circle');
            break;
          }
          // Unreadable file or format: remember it so the queue moves on (keeping an earlier
          // successful analysis when only its mood was missing).
          if (moodOnly) await saveMood(db, id, null);
          else await saveAnalysis(db, id, { embedding: null, styles: [], error: String((e as Error)?.message ?? e) });
        }
        void refreshAnalysisProgress();
        if (++sinceBump >= 5) {
          sinceBump = 0;
          bumpLibrarySoon();
        }
      }
    } finally {
      loop = null;
      useAnalysis.setState({ running: false, current: null });
      bumpLibrary();
      void refreshAnalysisProgress();
    }
  })();
}

export function stopAnalysis(): void {
  stopRequested = true;
}

/** After imports: keep going automatically once the user has opted in. */
export async function analyzeNewTracks(): Promise<void> {
  await refreshAnalysisProgress();
  const s = useAnalysis.getState();
  if (s.auto && s.done + s.failed < s.total) startAnalysis();
}
