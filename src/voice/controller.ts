import { requestRecordingPermissionsAsync } from 'expo-audio';

import { openDb } from '../db/client';
import {
  downloadVoiceModel,
  generatorAvailable,
  VOICE_MODEL,
  voiceModelReady,
} from '../lyrics/generate';
import { offlineRecognizer, Speech } from '../native/speech';
import { duckPlayback, restoreAudioMode } from '../player/engine';
import { haptic } from '../ui/primitives';
import { runCommand, type Outcome } from './actions';
import { type Awaiting, parseCommand, type VoiceCommand } from './grammar';
import {
  fallBackToUsEnglish,
  type Heard,
  type Listening,
  listenSystem,
  listenWhisper,
  offlineLanguage,
} from './listen';
import { learnedNames } from './aliases';
import { matchOption } from './phonetic';
import { loadVoicePrefs, useVoicePrefs } from './prefs';
import { say, stopSpeaking } from './speak';
import { hintNames, voiceIndex } from './resolve';
import { IDLE, useVoice, type VoiceOption } from './store';
import { currentTrack, usePlayer } from '../player/store';

/**
 * The voice assistant's flow: tap → listen (music lowered) → understand → act → show the result.
 * Only one command at a time; tapping while listening stops listening early.
 */

const DUCK = 0.2;
const RESULT_MS = 5000;
const ERROR_MS = 4000;

let session: Listening | null = null;
/** What "Confirm" on the card runs. */
let pending: (() => Promise<Outcome>) | null = null;
/** The "Which one?" choices on the card, which can also be picked by voice. */
let choices: VoiceOption[] | null = null;

/** What a reply should answer, if the card asked something. */
const awaiting = (): Awaiting => (pending ? 'confirm' : choices ? 'choose' : null);
let dismissTimer: ReturnType<typeof setTimeout> | undefined;

const set = (s: Partial<typeof IDLE>) => useVoice.setState(s);

function dismissLater(ms: number) {
  if (dismissTimer) clearTimeout(dismissTimer);
  dismissTimer = setTimeout(() => {
    pending = null;
    choices = null;
    useVoice.setState(IDLE);
  }, ms);
}

/** Closes the voice card (and stops listening). */
export function closeVoice(): void {
  if (dismissTimer) clearTimeout(dismissTimer);
  session?.cancel();
  session = null;
  pending = null;
  choices = null;
  stopSpeaking();
  if (useVoice.getState().phase !== 'downloading') useVoice.setState(IDLE);
}

/** Spoken replies (Settings → Voice assistant), off by default. */
function speak(text: string | null | undefined) {
  if (text && useVoicePrefs.getState().spoken) say(text);
}

/** "Type instead": the same commands from the keyboard (also a long press on the mic). */
export function startTyping(): void {
  if (dismissTimer) clearTimeout(dismissTimer);
  session?.cancel();
  session = null;
  useVoice.setState({ ...IDLE, phase: 'typing' });
}

/** Keeps the card up while you look at it. */
export function holdVoice(): void {
  if (dismissTimer) clearTimeout(dismissTimer);
}

function showError(message: string) {
  haptic.warning();
  speak(message);
  set({ phase: 'error', error: message, level: 0 });
  dismissLater(ERROR_MS);
}

/**
 * Names the recognizer should expect: the choices on the card, the playing song's artist and
 * album, learned names, then playlists and what you've played lately or most (see hintNames).
 */
async function libraryNames(limit: number): Promise<string[]> {
  const index = await voiceIndex(await openDb());
  const now = currentTrack(usePlayer.getState());
  const first = [
    ...(choices ?? []).map((c) => c.title),
    now?.artist,
    now?.album,
    ...(await learnedNames().catch(() => [])).slice(0, 20),
  ].filter((x): x is string => !!x);
  return hintNames(index, first, limit);
}

/** Which engine can listen right now. */
function engine(): 'system' | 'whisper' | 'offer' | null {
  if (offlineRecognizer()) return 'system';
  if (!generatorAvailable()) return null;
  return voiceModelReady() ? 'whisper' : 'offer';
}

async function allowed(kind: 'system' | 'whisper'): Promise<boolean> {
  try {
    if (kind === 'system') return (await Speech!.requestPermissionsAsync()).granted;
    return (await requestRecordingPermissionsAsync()).granted;
  } catch {
    return false;
  }
}

const handlers = {
  onPartial: (text: string) => set({ transcript: text }),
  onLevel: (level: number) => set({ level }),
};

async function listen(kind: 'system' | 'whisper'): Promise<Heard> {
  if (kind === 'system') {
    if (!(await offlineLanguage())) return { alternatives: [], error: 'unavailable' };
    const names = await libraryNames(100).catch(() => []);
    session = listenSystem(names, handlers);
    let heard = await session.done;
    if (heard.error === 'unavailable' && fallBackToUsEnglish()) {
      // The recognizer service needs a moment before it takes the next session.
      await new Promise((r) => setTimeout(r, 600));
      session = listenSystem(names, handlers);
      heard = await session.done;
    }
    return heard;
  }
  const names = await libraryNames(40).catch(() => []);
  session = listenWhisper(
    names.length ? `Play ${names.join(', ')}.` : 'Play the next song.',
    handlers,
  );
  return session.done;
}

/** Picks the first alternative that means something ("play X" over a misheard "pay X"). */
function understand(heard: Heard): { text: string; cmd: VoiceCommand } {
  const parsed = heard.alternatives.map((text) => ({ text, cmd: parseCommand(text, awaiting()) }));
  return parsed.find((p) => p.cmd.intent !== 'unknown') ?? parsed[0]!;
}

function show(o: Outcome) {
  switch (o.kind) {
    case 'done':
      pending = null;
      choices = null;
      haptic.success();
      speak(o.result.title);
      set({ phase: 'result', result: o.result, level: 0 });
      dismissLater(o.result.undo ? RESULT_MS + 2000 : RESULT_MS);
      return;
    case 'choose':
      pending = null;
      choices = o.options;
      haptic.tap();
      speak(o.prompt);
      set({ phase: 'choose', prompt: o.prompt, options: o.options, level: 0 });
      dismissLater(15000);
      return;
    case 'confirm':
      choices = null;
      haptic.tap();
      speak(o.title);
      pending = o.run;
      set({
        phase: 'confirm',
        level: 0,
        confirm: {
          title: o.title,
          message: o.message,
          label: o.confirm,
          icon: o.icon,
          destructive: o.destructive,
        },
      });
      dismissLater(30000);
      return;
    case 'error':
      pending = null;
      choices = null;
      showError(o.message);
  }
}

async function act(text: string, cmd: VoiceCommand) {
  // Answers to the card: "yes", "no", "the second one", "the Ed Sheeran one".
  if (cmd.intent === 'yes' && pending) return confirmVoice();
  if (cmd.intent === 'no' && (pending || choices)) {
    pending = null;
    choices = null;
    show({ kind: 'done', result: { title: 'Cancelled', icon: 'close-circle' } });
    return;
  }
  if (choices) {
    const options = choices;
    const i =
      cmd.intent === 'pick'
        ? cmd.index < 0
          ? options.length - 1
          : cmd.index
        : cmd.intent === 'unknown'
          ? matchOption(options, text)
          : -1;
    if (cmd.intent === 'pick' && !options[i])
      return showError(`There are only ${options.length} to choose from`);
    if (options[i]) {
      choices = null;
      return choose(options[i].run);
    }
  }
  try {
    show(await runCommand(cmd, show));
  } catch (e) {
    console.warn('[voice] command failed', text, e);
    showError('Something went wrong. Try again');
  }
}

/** Runs typed text as a command (same as saying it). */
export async function runText(text: string): Promise<void> {
  void loadVoicePrefs();
  if (dismissTimer) clearTimeout(dismissTimer);
  set({ ...IDLE, phase: 'thinking', transcript: text });
  await act(text, parseCommand(text, awaiting()));
}

/** "Confirm" on the card. */
export async function confirmVoice(): Promise<void> {
  const run = pending;
  pending = null;
  if (!run) return closeVoice();
  if (dismissTimer) clearTimeout(dismissTimer);
  set({ phase: 'thinking', confirm: null });
  try {
    show(await run());
  } catch (e) {
    console.warn('[voice] confirmed command failed', e);
    showError('Something went wrong. Try again');
  }
}

/** Runs a choice from the "Which one?" card. */
export async function choose(run: () => Promise<void>): Promise<void> {
  if (dismissTimer) clearTimeout(dismissTimer);
  set({ phase: 'thinking', options: [] });
  try {
    await run();
  } catch (e) {
    console.warn('[voice] choice failed', e);
    showError('Something went wrong. Try again');
  }
}

/** The mic button. */
export async function toggleVoice(): Promise<void> {
  const { phase } = useVoice.getState();
  if (phase === 'listening') {
    session?.stop();
    return;
  }
  if (phase === 'thinking' || phase === 'downloading') return;
  if (dismissTimer) clearTimeout(dismissTimer);
  stopSpeaking();
  void loadVoicePrefs();
  const kind = engine();
  if (!kind) return showError('Voice needs the latest musica build');
  if (kind === 'offer') {
    set({ ...IDLE, phase: 'offer' });
    return;
  }
  if (!(await allowed(kind)))
    return showError('Allow the microphone (and speech recognition) for musica in Settings');
  haptic.tap();
  set({ ...IDLE, phase: 'listening' });
  duckPlayback(DUCK);
  let heard: Heard;
  try {
    heard = await listen(kind);
    if (heard.error === 'unavailable' && kind === 'system' && generatorAvailable()) {
      // The phone's recognizer can't work offline after all: Whisper instead.
      if (!voiceModelReady()) {
        set({ ...IDLE, phase: 'offer' });
        return;
      }
      heard = await listen('whisper');
    }
  } finally {
    session = null;
    duckPlayback(1);
    await restoreAudioMode();
  }
  if (heard.error === 'cancelled') return;
  if (!heard.alternatives.length) {
    const messages: Record<string, string> = {
      'no-speech': 'Didn’t catch that. Tap the mic and try again',
      busy: 'musica is transcribing a song. Try again when it’s done',
      unavailable: 'Speech recognition isn’t available offline on this phone',
      'not-allowed': 'Allow the microphone for musica in Settings',
    };
    return showError(messages[heard.error ?? 'no-speech'] ?? 'Couldn’t listen. Try again');
  }
  const { text, cmd } = understand(heard);
  set({ phase: 'thinking', transcript: text, level: 0 });
  await act(text, cmd);
}

/** "Download" on the offer card: the user agreed to the one-time speech model download. */
export async function acceptVoiceDownload(): Promise<void> {
  set({ ...IDLE, phase: 'downloading', progress: 0 });
  try {
    await downloadVoiceModel((progress) => set({ progress }));
  } catch {
    return showError('Download failed · check your connection');
  }
  useVoice.setState(IDLE);
  await toggleVoice();
}

export const VOICE_MODEL_MB = VOICE_MODEL.mb;
