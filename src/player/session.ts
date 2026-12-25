import { setAudioModeAsync } from 'expo-audio';

import { MusicaMedia } from '../native/media';

/**
 * Puts the audio session in the player's mode: `.playback` that keeps playing in the background
 * and in silent mode, not mixed with other apps. On iOS it then switches the session to the
 * long-form route-sharing policy, without which picking a TV or speaker in the Now Playing AirPlay
 * menu (or the player's AirPlay button) leaves musica playing on the phone. expo-audio has no
 * option for the policy and resets it on every `setAudioModeAsync`, so it is applied right after.
 *
 * Anything that switches the session to record (Studio, voice input) must call this when it's done,
 * or AirPlay, Bluetooth and Screen Mirroring stay off for the player.
 */
export async function applyPlaybackSession(): Promise<void> {
  await setAudioModeAsync({
    playsInSilentMode: true,
    shouldPlayInBackground: true,
    interruptionMode: 'doNotMix',
    allowsRecording: false,
  });
  try {
    MusicaMedia?.enableLongFormAudio?.();
  } catch {
    // Playback still works on the system route.
  }
}
