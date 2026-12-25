import { requireOptionalNativeModule } from 'expo';

import { duckPlayback } from '../player/engine';

type SpeechModule = typeof import('expo-speech');

let mod: SpeechModule | null | undefined;

/** expo-speech, or null in Jest and in builds made before spoken replies. */
function speech(): SpeechModule | null {
  if (mod === undefined) {
    try {
      // Required lazily: the package loads its native module on import.
      mod = requireOptionalNativeModule('ExpoSpeech')
        ? // eslint-disable-next-line @typescript-eslint/no-require-imports
          (require('expo-speech') as SpeechModule)
        : null;
    } catch {
      mod = null;
    }
  }
  return mod;
}

export const canSpeak = () => !!speech();

/**
 * Says a short reply with the phone's own (offline) voice, with the music lowered meanwhile. On
 * iOS the system runs speech in its own audio session, so the player's session (and AirPlay)
 * is left alone.
 */
export function say(text: string): void {
  const s = speech();
  if (!s || !text.trim()) return;
  void s.stop();
  duckPlayback(0.3);
  const restore = () => duckPlayback(1);
  s.speak(text, {
    language: 'en-IN',
    useApplicationAudioSession: false,
    onDone: restore,
    onStopped: restore,
    onError: restore,
  });
}

export function stopSpeaking(): void {
  const s = speech();
  if (s) void s.stop();
}
