import {
  AudioModule,
  AudioQuality,
  IOSOutputFormat,
  type RecordingOptions,
  setAudioModeAsync,
} from 'expo-audio';
import { Platform } from 'react-native';

import { transcribeCommand } from '../lyrics/generate';
import { Speech } from '../native/speech';

/**
 * Listening for one voice command: the phone's on-device recognizer when it has one, else a short
 * recording transcribed by Whisper. Both report a live level and stop by themselves after a pause.
 */

export interface ListenHandlers {
  onPartial(text: string): void;
  onLevel(level: number): void;
}

export type ListenError =
  'no-speech' | 'not-allowed' | 'unavailable' | 'busy' | 'failed' | 'cancelled';

export interface Heard {
  /** Transcripts, best first (empty when nothing was understood). */
  alternatives: string[];
  error?: ListenError;
}

export interface Listening {
  done: Promise<Heard>;
  /** Stops listening and uses what was heard so far. */
  stop(): void;
  /** Stops and discards. */
  cancel(): void;
}

const clamp = (x: number) => Math.max(0, Math.min(1, x));

/** en-IN hears Indian names and Hinglish best; en-US is everywhere. */
let lang = 'en-IN';

/**
 * The English the phone can recognize offline: Android lists its installed language packs (a
 * missing pack fails with "not yet downloaded"), so pick one that's there. Null when none is
 * installed. iOS checks per language itself. Asked each time: packs can be installed later.
 */
export async function offlineLanguage(): Promise<string | null> {
  if (Platform.OS !== 'android') return lang;
  let installed: string[];
  try {
    installed = (await Speech!.getSupportedLocales({})).installedLocales.map((l) =>
      l.replace('_', '-').toLowerCase(),
    );
  } catch {
    // Unknown: try en-IN and fall back if it fails.
    return lang;
  }
  const pick =
    ['en-in', 'en-us', 'en-gb'].find((l) => installed.includes(l)) ??
    installed.find((l) => l.startsWith('en'));
  if (!pick) return null;
  const [a, b] = pick.split('-');
  lang = b ? `${a}-${b.toUpperCase()}` : a!;
  return lang;
}

export function listenSystem(contextualStrings: string[], h: ListenHandlers): Listening {
  const s = Speech!;
  let alts: string[] = [];
  let partial = '';
  let error: ListenError | undefined;
  let cancelled = false;
  let resolve!: (h: Heard) => void;
  const done = new Promise<Heard>((r) => (resolve = r));
  const subs = [
    s.addListener('result', (e) => {
      const texts = e.results.map((r) => r.transcript.trim()).filter(Boolean);
      if (!texts.length) return;
      if (e.isFinal) alts = texts;
      partial = texts[0]!;
      h.onPartial(partial);
    }),
    // About -2 (silence) to 10 (loud).
    s.addListener('volumechange', (e) => h.onLevel(clamp((e.value + 2) / 12))),
    s.addListener('error', (e) => {
      switch (e.error) {
        case 'aborted':
          error = 'cancelled';
          break;
        case 'no-speech':
        case 'speech-timeout':
          error = 'no-speech';
          break;
        case 'language-not-supported':
        case 'service-not-allowed':
          error = 'unavailable';
          break;
        // On iOS also "no on-device recognition for this language" (permission was granted first).
        case 'not-allowed':
          error = 'unavailable';
          break;
        case 'busy':
          error = 'busy';
          break;
        default:
          error = 'failed';
      }
    }),
    s.addListener('end', () => {
      for (const sub of subs) sub.remove();
      if (!alts.length && partial) alts = [partial];
      if (cancelled) return resolve({ alternatives: [], error: 'cancelled' });
      if (alts.length) return resolve({ alternatives: alts });
      resolve({ alternatives: [], error: error ?? 'no-speech' });
    }),
  ];
  try {
    s.start({
      lang,
      interimResults: true,
      maxAlternatives: 5,
      continuous: false,
      requiresOnDeviceRecognition: true,
      addsPunctuation: false,
      contextualStrings: contextualStrings.slice(0, 100),
      iosTaskHint: 'search',
      // Keeps the music on its route (AirPlay, Bluetooth speakers) while the mic is on.
      iosCategory: {
        category: 'playAndRecord',
        categoryOptions: [
          'defaultToSpeaker',
          'allowBluetooth',
          'allowBluetoothA2DP',
          'allowAirPlay',
        ],
        mode: 'default',
      },
      volumeChangeEventOptions: { enabled: true, intervalMillis: 100 },
      androidIntentOptions: {
        EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS: 1200,
        EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS: 1000,
      },
    });
  } catch {
    for (const sub of subs) sub.remove();
    resolve({ alternatives: [], error: 'failed' });
  }
  return {
    done,
    stop: () => s.stop(),
    cancel: () => {
      cancelled = true;
      s.abort();
    },
  };
}

/** After "language not supported", the next try uses US English. */
export function fallBackToUsEnglish(): boolean {
  if (lang === 'en-US') return false;
  lang = 'en-US';
  return true;
}

// ---------- Whisper ----------

const RECORDING: Partial<RecordingOptions> =
  Platform.OS === 'ios'
    ? ({
        extension: '.wav',
        sampleRate: 16000,
        numberOfChannels: 1,
        bitRate: 256000,
        isMeteringEnabled: true,
        outputFormat: IOSOutputFormat.LINEARPCM,
        audioQuality: AudioQuality.HIGH,
        linearPCMBitDepth: 16,
        linearPCMIsBigEndian: false,
        linearPCMIsFloat: false,
      } as Partial<RecordingOptions>)
    : ({
        extension: '.m4a',
        sampleRate: 16000,
        numberOfChannels: 1,
        bitRate: 64000,
        isMeteringEnabled: true,
        outputFormat: 'mpeg4',
        audioEncoder: 'aac',
      } as Partial<RecordingOptions>);

/** dB above which it's speech; quieter than `QUIET` this long after speech ends the command. */
const LOUD = -32;
const QUIET = -42;
const END_SILENCE_MS = 1100;
const NO_SPEECH_MS = 5000;
const MAX_MS = 8000;

export function listenWhisper(prompt: string, h: ListenHandlers): Listening {
  let finished = false;
  let cancelled = false;
  const done = (async (): Promise<Heard> => {
    await setAudioModeAsync({
      allowsRecording: true,
      playsInSilentMode: true,
      interruptionMode: 'doNotMix',
    });
    // A plain recorder (not the hook): this runs outside React. The rule can't see native classes.
    // eslint-disable-next-line import/namespace
    const rec = new AudioModule.AudioRecorder(RECORDING);
    try {
      await rec.prepareToRecordAsync();
      rec.record();
      const started = Date.now();
      let spoke = false;
      let quietSince = 0;
      await new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          const db = rec.getStatus().metering ?? -160;
          h.onLevel(clamp((db + 60) / 50));
          const now = Date.now();
          if (db > LOUD) {
            spoke = true;
            quietSince = 0;
          } else if (spoke && db < QUIET) quietSince ||= now;
          const end =
            finished ||
            now - started > MAX_MS ||
            (!spoke && now - started > NO_SPEECH_MS) ||
            (spoke && quietSince > 0 && now - quietSince > END_SILENCE_MS);
          if (end) {
            clearInterval(timer);
            resolve();
          }
        }, 100);
      });
      await rec.stop();
      if (cancelled) return { alternatives: [], error: 'cancelled' };
      if (!spoke || !rec.uri) return { alternatives: [], error: 'no-speech' };
      h.onLevel(0);
      const text = await transcribeCommand(rec.uri, prompt);
      return text ? { alternatives: [text] } : { alternatives: [], error: 'no-speech' };
    } catch (e) {
      if ((e as Error)?.message === 'busy') return { alternatives: [], error: 'busy' };
      return { alternatives: [], error: 'failed' };
    } finally {
      rec.release();
    }
  })();
  return {
    done,
    stop: () => {
      finished = true;
    },
    cancel: () => {
      cancelled = finished = true;
    },
  };
}
