import { AppState } from 'react-native';

import type { Db } from './db/types';
import { onSongsEdited } from './db/repos/library';
import { onLyricsChanged } from './db/repos/lyrics';
import { useImport } from './import/queue';
import { recoverSinglesArtwork } from './import/singlesArtwork';
import { gcArtwork } from './lib/maintenance';
import { autoLyricsForNewTracks } from './lyrics/auto';
import { analyzeNewTracks } from './ml/queue';
import { levelNewTracks, startLeveling } from './player/leveling';
import { startEnrich } from './online/enrich';
import { loadOnline, useOnline } from './online/settings';
import { refreshRemixLyrics } from './remix/lyrics';
import { pruneReplacedRemixes } from './remix/prune';
import { maybeMakeWeeklyMix } from './remix/weekly';
import { bumpLibrary } from './store/library';
import { loadStudioSettings } from './studio/model';
import { cleanupStudioFiles } from './studio/prepare';
import { resumePrepareQueue } from './studio/queue';

/** Housekeeping waits this long after the first render. */
export const MAINTENANCE_DELAY_MS = 3000;
/** Background loops (lookups, analysis, lyrics) start after this, once Home has loaded. */
export const LOOPS_DELAY_MS = 5000;
/** The weekly mix (when it's on and due) waits for the rest to settle. */
export const WEEKLY_DELAY_MS = 90_000;

/**
 * Everything the app starts in the background, loaded (with `require`) and run after the first
 * render so it doesn't compete with it for the database and the JS thread. The queue is restored
 * before this, by the root layout. Returns a function that removes the listeners and cancels
 * whatever hasn't started yet.
 */
export function startBackgroundWork(db: Db): () => void {
  const offs: (() => void)[] = [];
  let stopped = false;

  // Remix lyrics follow their songs' lyrics.
  offs.push(
    onLyricsChanged((ids) => {
      void refreshRemixLyrics(db, ids)
        .then((n) => n && bumpLibrary())
        .catch(() => {});
    }),
  );
  // Renamed songs are looked up again online (genres, mood, lyrics); their remixes follow.
  offs.push(
    onSongsEdited(({ identity }) => {
      if (!identity.length) return;
      startEnrich();
      void autoLyricsForNewTracks().catch(() => {});
      void refreshRemixLyrics(db, identity).catch(() => {});
    }),
  );
  // New songs join the analysis and lyrics queues once an import finishes.
  offs.push(
    useImport.subscribe((s, prev) => {
      if (prev.running && !s.running && s.added) {
        void analyzeNewTracks().catch(() => {});
        levelNewTracks();
        void autoLyricsForNewTracks(true).catch(() => {});
        startEnrich();
      }
    }),
  );
  void loadStudioSettings().catch(() => {});
  void startLeveling().catch(() => {});
  // Settings shows these right away; turning lookups on later starts filling in missing info.
  void loadOnline()
    .then(() => {
      if (stopped) return;
      offs.push(
        useOnline.subscribe((s, prev) => {
          if (s.enabled && !prev.enabled) startEnrich();
        }),
      );
    })
    .catch(() => {});

  const later = (ms: number, fn: () => void) => {
    const t = setTimeout(() => !stopped && fn(), ms);
    offs.push(() => clearTimeout(t));
  };

  later(MAINTENANCE_DELAY_MS, () => {
    void gcArtwork(db).catch(() => {});
    // Covers for songs that became singles (they used to share "Unknown Album").
    void recoverSinglesArtwork().catch(() => {});
    // One evolution per artist and one remix per album: older ones are replaced.
    void pruneReplacedRemixes().catch(() => {});
    // Clean up first: it removes folders of songs that aren't prepared (yet).
    void cleanupStudioFiles()
      .catch(() => {})
      .then(() => resumePrepareQueue())
      .catch(() => {});
  });

  later(LOOPS_DELAY_MS, () => {
    // Fills in missing genres, moods and years from free services (when lookups are on).
    startEnrich();
    // Resume on-device analysis and background lyrics if the user turned them on.
    void analyzeNewTracks().catch(() => {});
    void autoLyricsForNewTracks().catch(() => {});
  });

  // "Your week in a mix", when it's on and due: a while after launch, and when musica comes back.
  later(WEEKLY_DELAY_MS, () => void maybeMakeWeeklyMix().catch(() => {}));
  const app = AppState.addEventListener('change', (s) => {
    if (s === 'active' && !stopped) void maybeMakeWeeklyMix().catch(() => {});
  });
  offs.push(() => app.remove());

  return () => {
    stopped = true;
    for (const off of offs.splice(0)) off();
  };
}
