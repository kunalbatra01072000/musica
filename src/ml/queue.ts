import { AppState } from 'react-native';
import { create } from 'zustand';

import { openDb } from '../db/client';
import { addSuggestions, analysisProgress, saveAnalysis, unanalyzedIds } from '../db/repos/analysis';
import { getTracksByIds } from '../db/repos/library';
import { getSetting, setSetting } from '../db/repos/settings';
import { bumpLibrary } from '../store/library';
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
}

export const useAnalysis = create<AnalysisState>(() => ({
  running: false,
  done: 0,
  failed: 0,
  total: 0,
  current: null,
  auto: false,
}));

let stopRequested = false;
let loop: Promise<void> | null = null;

export async function refreshAnalysisProgress(): Promise<void> {
  const db = await openDb();
  const p = await analysisProgress(db);
  const auto = await getSetting(db, 'ml.auto', false);
  useAnalysis.setState({ ...p, auto });
}

/**
 * Analyses every unanalysed track, one at a time, while the app is in the foreground.
 * etryFailed (a user-initiated start) also retries tracks that failed in earlier runs.
 */
export function startAnalysis(retryFailed = false): void {
  if (!analysisAvailable() || loop) return;
  const retryBefore = retryFailed ? Date.now() : 0;
  stopRequested = false;
  useAnalysis.setState({ running: true, auto: true });
  loop = (async () => {
    const db = await openDb();
    await setSetting(db, 'ml.auto', true);
    let sinceBump = 0;
    try {
      while (!stopRequested) {
        if (AppState.currentState !== 'active') {
          await new Promise((r) => setTimeout(r, 2000));
          continue;
        }
        const [id] = await unanalyzedIds(db, 1, retryBefore);
        if (id === undefined) break;
        const [t] = await getTracksByIds(db, [id]);
        if (!t) break;
        useAnalysis.setState({ current: t.title });
        try {
          const r = await analyzeTrack(t);
          await saveAnalysis(db, id, r);
          if (r.suggestions.length) await addSuggestions(db, id, r.suggestions);
        } catch (e) {
          if (e instanceof ModelUnavailableError) {
            // Don't retry (and fail) on every launch; the user can start it again in Settings.
            await setSetting(db, 'ml.auto', false);
            useAnalysis.setState({ auto: false });
            toast(`Genre detection is unavailable: ${e.message}`, 'alert-circle');
            break;
          }
          // Unreadable file or format: remember it so the queue moves on.
          await saveAnalysis(db, id, { embedding: null, styles: [], error: String((e as Error)?.message ?? e) });
        }
        void refreshAnalysisProgress();
        if (++sinceBump >= 5) {
          sinceBump = 0;
          bumpLibrary();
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
