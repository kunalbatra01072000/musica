import { requestRecordingPermissionsAsync } from 'expo-audio';

import { heavyJobBusy } from '../lib/heavyJobs';
import { deleteQuietly } from '../lib/paths';
import { MusicaStudio } from '../native/studio';
import { pause as pausePlayer, restoreAudioMode } from '../player/engine';
import { measureTakeDelay } from './align';
import {
  CHECK_SECONDS,
  clickTrackFile,
  outputName,
  plausibleLatency,
  routeId,
  saveLatency,
} from './latency';
import { setSinging } from './prepare';
import { newTakePath } from './recordings';

export type CheckStage = 'listening' | 'measuring';

/**
 * Plays a click track through the current output while recording the mic, and stores how late
 * the clicks (or your claps along with them, on headphones) arrive for this output.
 */
export async function runLatencyCheck(
  onStage?: (s: CheckStage) => void,
): Promise<{ label: string; ms: number }> {
  const studio = MusicaStudio;
  if (!studio) throw new Error('Install the latest musica build to use Studio');
  if (heavyJobBusy())
    throw new Error('musica is busy preparing a song or making a remix. Try again when it’s done');
  const perm = await requestRecordingPermissionsAsync().catch(() => null);
  if (!perm?.granted) throw new Error('Allow microphone access for musica in Settings to check timing');
  await pausePlayer();
  // Counts as singing for the heavy-job gate: nothing else heavy starts meanwhile.
  setSinging(true);
  const clicks = clickTrackFile().uri;
  const take = newTakePath();
  let loaded = false;
  try {
    await studio.load(clicks, clicks);
    loaded = true;
    studio.setMix({ music: 1, guide: 0, voice: 0, echo: 0, reverb: 0, key: 0 });
    studio.setMonitor(false);
    const id = routeId(studio.route(), outputName());
    studio.seek(0);
    await studio.startRecording(take);
    studio.play();
    onStage?.('listening');
    await new Promise((r) => setTimeout(r, (CHECK_SECONDS - 0.5) * 1000));
    const r = await studio.stopRecording();
    studio.pause();
    onStage?.('measuring');
    const ms = await measureTakeDelay(take, clicks, r.songStart);
    if (!plausibleLatency(ms))
      throw new Error(
        'Couldn’t hear the clicks clearly. Turn the volume up (on headphones, clap along with each click) and try again',
      );
    const rounded = Math.round(ms);
    await saveLatency(id.key, { ms: rounded, at: Date.now(), label: id.label });
    return { label: id.label, ms: rounded };
  } finally {
    if (loaded) studio.unload();
    deleteQuietly(take);
    setSinging(false);
    // The check switched the audio session to record: hand it back so AirPlay keeps working.
    await restoreAudioMode();
  }
}
