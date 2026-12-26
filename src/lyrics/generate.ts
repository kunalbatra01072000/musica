import { Directory, File, Paths } from 'expo-file-system';

import { openDb } from '../db/client';
import type { TrackRow } from '../db/repos/library';
import { setLyrics } from '../db/repos/lyrics';
import { absUri } from '../lib/paths';
import { MusicaMedia } from '../native/media';
import { bumpLyrics } from '../store/library';
import { type EditLine, toLrc } from './editor';
import { romanizeHindi } from './hindi';

export type ModelKind = 'base' | 'small';

export const WHISPER_MODELS: Record<ModelKind, { file: string; url: string; mb: number; label: string }> = {
  base: {
    file: 'ggml-base.bin',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin',
    mb: 142,
    label: 'Standard',
  },
  small: {
    file: 'ggml-small.bin',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.bin',
    mb: 466,
    label: 'Accurate',
  },
};

const modelsDir = () => new Directory(Paths.document, 'models');
const modelFile = (k: ModelKind) => new File(modelsDir(), WHISPER_MODELS[k].file);

export const generatorAvailable = () => !!MusicaMedia;

/** The downloaded model, preferring the more accurate one. */
export function installedModel(): ModelKind | null {
  if (modelFile('small').exists) return 'small';
  if (modelFile('base').exists) return 'base';
  return null;
}

export async function downloadModel(kind: ModelKind, onProgress?: (f: number) => void): Promise<void> {
  const dir = modelsDir();
  dir.create({ idempotent: true, intermediates: true });
  const dest = modelFile(kind);
  const part = new File(dir, `${WHISPER_MODELS[kind].file}.part`);
  if (part.exists) part.delete();
  await File.downloadFileAsync(WHISPER_MODELS[kind].url, part, {
    idempotent: true,
    onProgress: (p) => {
      if (p.totalBytes > 0) onProgress?.(p.bytesWritten / p.totalBytes);
    },
  });
  if (dest.exists) dest.delete();
  part.moveSync(dest);
}

export function deleteModels(): void {
  for (const k of ['base', 'small'] as const) if (modelFile(k).exists) modelFile(k).delete();
}

/** Music marks Whisper wraps sung lines in ("♪ We were going way too fast ♪"). */
const NOTE_EDGES = /^[\s♪♫]+|[\s♪♫]+$/g;
/** A whole line that is just an annotation: "[Music]", "[BLANK_AUDIO]", "(upbeat music)", "*laughs*". */
const ANNOTATION = /^(\[[^\]]*\]|\([^)]*\)|\{[^}]*\}|\*[^*]*\*)$/;
/** Lines without a single letter or digit ("...", "- -") aren't lyrics either. */
const HAS_WORD = /[\p{L}\p{N}]/u;

/** Whisper segments (10 ms units) → editable lines, without annotations and runaway repeats. */
export function segmentsToLines(segments: { text: string; t0: number; t1: number }[]): EditLine[] {
  const out: EditLine[] = [];
  let repeats = 0;
  for (const s of segments) {
    const text = s.text.replace(/\s+/g, ' ').replace(NOTE_EDGES, '');
    if (!text || ANNOTATION.test(text) || !HAS_WORD.test(text)) continue;
    const prev = out[out.length - 1];
    if (prev && prev.text.toLowerCase() === text.toLowerCase()) {
      // Whisper sometimes loops on one line; real choruses rarely repeat more than 3 times in a row.
      if (++repeats >= 3) continue;
    } else repeats = 0;
    out.push({ time: Math.max(0, s.t0 / 100), text });
  }
  return out;
}

/** The part of whisper.rn's API used here (its sources don't type-check under this project's settings). */
interface WhisperContext {
  transcribe(
    path: string,
    options: {
      language?: string;
      prompt?: string;
      temperatureInc?: number;
      bestOf?: number;
      duration?: number;
      maxLen?: number;
      tokenTimestamps?: boolean;
      /** Writes English instead of what was sung. */
      translate?: boolean;
      onProgress?: (percent: number) => void;
    },
  ): {
    stop: () => Promise<void>;
    promise: Promise<{ segments: { text: string; t0: number; t1: number }[]; language?: string; isAborted?: boolean }>;
  };
  release(): Promise<void>;
}
interface WhisperModule {
  initWhisper(options: { filePath: string }): Promise<WhisperContext>;
  toggleNativeLog(enabled: boolean): Promise<void>;
}
let ctx: { kind: ModelKind | 'voice'; context: WhisperContext } | null = null;
let nativeLogRouted = false;
let current: { stop: () => Promise<void> } | null = null;
/** Jobs numbered up to here were stopped; checked between steps, as Whisper may not have started. */
let jobSeq = 0;
let stoppedUpTo = 0;

export const cancelGeneration = () => {
  stoppedUpTo = jobSeq;
  void current?.stop();
};

/** Thrown by transcribeTrack; the message says which step failed. */
export class TranscribeError extends Error {}

/** Asked for a song's meaning, but it's sung in English already. */
export class AlreadyEnglish extends Error {}

/**
 * The song's meaning in English (Whisper's translate task), as timed lines. Same queue as lyrics;
 * throws AlreadyEnglish for English songs. Rough: the speech model translates what it hears.
 */
export function translateTrack(t: TrackRow, onProgress?: (f: number) => void): Promise<EditLine[]> {
  if (running === 'auto') cancelGeneration();
  const run = queue.then(async () => {
    running = 'manual';
    try {
      const { segments } = await whisperRun(absUri(t.filePath)!, { translate: true }, onProgress);
      return segmentsToLines(segments);
    } finally {
      running = null;
    }
  });
  queue = run.catch(() => undefined);
  return run;
}

/** The transcription was stopped (Stop button, or a song you asked for took over); nothing saved. */
export class TranscribeCancelled extends Error {}

/** Whose job is running: a song you asked for, or the background generator. */
export type TranscribeOwner = 'manual' | 'auto';

let queue: Promise<unknown> = Promise.resolve();
let running: TranscribeOwner | null = null;

/** True while a background job transcribes. */
export const autoTranscribing = () => running === 'auto';

/** True while any song is being transcribed (asked for or in the background). */
export const transcribing = () => running !== null;

/**
 * Frees the speech model (0.5\u20131 GB) once nothing is transcribing. Studio calls this before
 * separating a song: both models at once run the phone out of memory.
 */
export async function releaseSpeechModel(): Promise<void> {
  await queue;
  if (running) return;
  const old = ctx;
  ctx = null;
  await old?.context.release().catch(() => {});
}

const reason = (e: unknown) => String((e as Error)?.message ?? e).replace(/^Error:\s*/, '');

async function step<T>(label: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof TranscribeCancelled) throw e;
    throw new TranscribeError(`${label}: ${reason(e)}`);
  }
}

/**
 * Transcribes a song on this phone and stores the result as `generated` lyrics.
 * Returns the number of lines. Jobs run one at a time (one speech model in memory); a song you
 * ask for stops a background job, which then tries that song again later.
 */
export function transcribeTrack(
  t: TrackRow,
  onProgress?: (f: number) => void,
  owner: TranscribeOwner = 'manual',
): Promise<number> {
  if (owner === 'manual' && running === 'auto') cancelGeneration();
  const run = queue.then(async () => {
    running = owner;
    try {
      return await transcribeNow(t, onProgress);
    } finally {
      running = null;
    }
  });
  queue = run.catch(() => undefined);
  return run;
}

type Segment = { text: string; t0: number; t1: number };

/** Where (as a fraction of the song) the language is listened for: intros are often instrumental. */
const DETECT_AT = [0.35, 0.6];
const DETECT_SECONDS = 30;

/**
 * The song's language from what Whisper heard at a few places. Urdu is the same spoken language
 * as Hindi (Whisper often says "ur" for Bollywood songs), and Hinglish songs switch back and forth,
 * so any Hindi makes it a Hindi song.
 */
export function pickLanguage(heard: string[]): string {
  const langs = heard.filter(Boolean).map((l) => (l === 'ur' ? 'hi' : l));
  if (!langs.length) return 'auto';
  if (langs.includes('hi')) return 'hi';
  if (langs.every((l) => l === langs[0])) return langs[0]!;
  return langs.includes('en') ? 'en' : langs[0]!;
}

/**
 * Without a hint Whisper often hears a whole song as "[MUSIC PLAYING]"; music notes make it write
 * the singing down. For Hindi the notes make the Accurate model skip verses, while a line of
 * Hinglish makes it write the song in Roman script (the usual way). A Devanagari hint makes it
 * loop, and the Standard model just repeats any hint, so those keep the notes.
 */
export const HINGLISH_PROMPT = '♪ Dil ki baatein, pyaar ke geet, yeh zindagi ke rang ♪';
const promptFor = (language: string, kind: ModelKind) =>
  language === 'hi' && kind === 'small' ? HINGLISH_PROMPT : '♪ ♪ ♪';

const wordsOf = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);

/** True if `a` appears word for word somewhere in `b`. */
function isStretchOf(a: string[], b: string[]): boolean {
  for (let s = 0; s + a.length <= b.length; s++) if (a.every((w, k) => w === b[s + k])) return true;
  return false;
}

/**
 * Drops runs of segments (whole lines, or single words when timing words) that only repeat the
 * hint: 4+ words in a row taken straight from it.
 */
export function dropPromptEcho<T extends { text: string }>(segments: T[], prompt: string): T[] {
  const hint = wordsOf(prompt);
  if (hint.length < 4) return segments;
  const out: T[] = [];
  let i = 0;
  while (i < segments.length) {
    let heard: string[] = [];
    let end = -1;
    for (let j = i; j < segments.length; j++) {
      heard = heard.concat(wordsOf(segments[j]!.text));
      if (!isStretchOf(heard, hint)) break;
      if (heard.length >= 4) end = j;
    }
    if (end >= 0) i = end + 1;
    else out.push(segments[i++]!);
  }
  return out;
}

type Job = ReturnType<WhisperContext['transcribe']>;

async function runJob(job: Job): Promise<{ segments: Segment[]; language?: string }> {
  current = job;
  let out;
  try {
    out = await job.promise;
  } catch (e) {
    // Start from a fresh context next time in case this one is unusable.
    const old = ctx;
    ctx = null;
    void old?.context.release().catch(() => {});
    throw e;
  } finally {
    current = null;
  }
  if (out.isAborted) throw new TranscribeCancelled('Stopped');
  return out;
}

/**
 * Decodes `audioUri` and runs Whisper on it; segment times are in 10 ms units. The language is
 * detected from the middle of the song rather than its (often instrumental) start.
 */
async function whisperRun(
  audioUri: string,
  options: { maxLen?: number; tokenTimestamps?: boolean; translate?: boolean },
  onProgress?: (f: number) => void,
): Promise<{ segments: Segment[]; language: string }> {
  const media = MusicaMedia;
  const kind = installedModel();
  if (!media || !kind) throw new TranscribeError('Speech model not installed');
  const wav = new File(Paths.cache, 'lyrics.wav');
  const clip = new File(Paths.cache, 'lyrics-clip.wav');
  const path = (f: File) => f.uri.replace(/^file:\/\//, '');
  const job = ++jobSeq;
  const checkStop = () => {
    if (job <= stoppedUpTo) throw new TranscribeCancelled('Stopped');
  };
  try {
    onProgress?.(0.02);
    const samples = await step("Couldn't read the song", async () => {
      const n = await media.decodePcm(audioUri, wav.uri, 0, 0, 'wav');
      if (!n) throw new Error('no audio found');
      return n;
    });
    checkStop();
    const context = await step("Couldn't load the speech model", async () => {
      // Required lazily: the native module loads on import.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { initWhisper, toggleNativeLog } = require('whisper.rn/index') as WhisperModule;
      // whisper.cpp logs to stderr by default, and a blocked stderr write holds the stdio lock
      // that React Native's own logging (e.g. on a memory warning) then waits for on the main
      // thread, which gets the app killed. Routed to JS instead, where nothing listens.
      if (!nativeLogRouted) {
        nativeLogRouted = true;
        await toggleNativeLog(true).catch(() => {});
      }
      if (!ctx || ctx.kind !== kind) {
        const old = ctx;
        ctx = null;
        await old?.context.release().catch(() => {});
        ctx = { kind, context: await initWhisper({ filePath: path(modelFile(kind)) }) };
      }
      return ctx.context;
    });
    checkStop();

    // Whisper only listens to the first 30 s of what it's given to tell the language.
    const seconds = samples / 16000;
    let language = 'auto';
    if (seconds >= 2 * DETECT_SECONDS) {
      const heard: string[] = [];
      for (const [i, at] of DETECT_AT.entries()) {
        await step("Couldn't read the song", () =>
          media.decodePcm(audioUri, clip.uri, seconds * at, DETECT_SECONDS, 'wav'),
        );
        checkStop();
        // Only the language is needed: one greedy pass, no retries at higher temperatures (which
        // can take minutes on a clip that's mostly music).
        const r = await step('Transcription failed', () =>
          runJob(
            context.transcribe(path(clip), {
              language: 'auto',
              prompt: '♪ ♪ ♪',
              temperatureInc: 0,
              bestOf: 1,
              duration: 1000,
            }),
          ),
        );
        heard.push(r.language ?? '');
        onProgress?.(0.04 + ((i + 1) / DETECT_AT.length) * 0.08);
        checkStop();
      }
      language = pickLanguage(heard);
    }

    if (options.translate && language === 'en') throw new AlreadyEnglish('This song is in English');
    // Translations are in English: a Hinglish hint would pull them back to Hindi.
    const prompt = options.translate ? '? ? ?' : promptFor(language, kind);
    const res = await step('Transcription failed', () =>
      runJob(
        context.transcribe(path(wav), {
          language,
          prompt,
          ...options,
          onProgress: (p: number) => onProgress?.(0.12 + (p / 100) * 0.88),
        }),
      ),
    );
    // Over instrumental parts Whisper sometimes writes the hint itself down.
    const segments = dropPromptEcho(res.segments, prompt);
    return { segments, language: language === 'auto' ? (res.language ?? '') : language };
  } finally {
    current = null;
    if (wav.exists) wav.delete();
    if (clip.exists) clip.delete();
  }
}

async function transcribeNow(t: TrackRow, onProgress?: (f: number) => void): Promise<number> {
  const { segments, language } = await whisperRun(absUri(t.filePath)!, {}, onProgress);
  let lines = segmentsToLines(segments);
  // Hindi lyrics are written in Roman script ("Tum hi ho"), the usual way online.
  if (language === 'hi')
    lines = lines.map((l) => ({ ...l, text: romanizeHindi(l.text) }));
  if (lines.length) {
    await setLyrics(await openDb(), t.id, 'generated', toLrc(lines, { title: t.title, artist: t.artist, album: t.album }));
    bumpLyrics();
  }
  return lines.length;
}

/**
 * Words with their times (s) heard in a recording, e.g. a song's isolated vocals for karaoke.
 * Runs in the same one-at-a-time queue as lyrics; stops a background lyrics job.
 */
export function transcribeWords(audioUri: string, onProgress?: (f: number) => void): Promise<[number, number, string][]> {
  if (running === 'auto') cancelGeneration();
  const run = queue.then(async () => {
    running = 'manual';
    try {
      const { segments, language } = await whisperRun(audioUri, { maxLen: 1, tokenTimestamps: true }, onProgress);
      const roman = language === 'hi';
      return segments
        .map((sg) => {
          const w = sg.text.replace(/[\u266a\u266b]/g, '').trim();
          return [sg.t0 / 100, sg.t1 / 100, roman ? romanizeHindi(w, false) : w] as [number, number, string];
        })
        .filter(([, , w]) => /[\p{L}\p{N}]/u.test(w) && !/^[[(*{]/.test(w));
    } finally {
      running = null;
    }
  });
  queue = run.catch(() => undefined);
  return run;
}

// ---------- Voice commands ----------

/**
 * The voice assistant's own small model (multilingual, quantized), used only on phones without
 * on-device speech recognition. The lyrics models work too, just slower.
 */
export const VOICE_MODEL = {
  file: 'ggml-base-q5_1.bin',
  url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q5_1.bin',
  mb: 57,
};
const voiceFile = () => new File(modelsDir(), VOICE_MODEL.file);

/** A model voice commands can use: the voice model, else a lyrics model. */
export const voiceModelReady = () => voiceFile().exists || installedModel() !== null;

export const voiceModelInstalled = () => voiceFile().exists;

export function deleteVoiceModel(): void {
  if (voiceFile().exists) voiceFile().delete();
}

export async function downloadVoiceModel(onProgress?: (f: number) => void): Promise<void> {
  const dir = modelsDir();
  dir.create({ idempotent: true, intermediates: true });
  const part = new File(dir, `${VOICE_MODEL.file}.part`);
  if (part.exists) part.delete();
  await File.downloadFileAsync(VOICE_MODEL.url, part, {
    idempotent: true,
    onProgress: (p) => {
      if (p.totalBytes > 0) onProgress?.(p.bytesWritten / p.totalBytes);
    },
  });
  const dest = voiceFile();
  if (dest.exists) dest.delete();
  part.moveSync(dest);
}

let voiceRelease: ReturnType<typeof setTimeout> | undefined;

/**
 * What was said in a short recording (any format; decoded to 16 kHz here). `prompt` nudges Whisper
 * toward the library's spellings. A background lyrics job is stopped (it retries later); while a
 * song you asked for is being transcribed this throws `TranscribeError('busy')` instead.
 */
export function transcribeCommand(audioUri: string, prompt: string): Promise<string> {
  if (running === 'manual') return Promise.reject(new TranscribeError('busy'));
  if (running === 'auto') cancelGeneration();
  if (voiceRelease) clearTimeout(voiceRelease);
  const run = queue.then(async () => {
    running = 'manual';
    const wav = new File(Paths.cache, 'voice.wav');
    const path = (f: File) => f.uri.replace(/^file:\/\//, '');
    try {
      const media = MusicaMedia;
      const kind: ModelKind | 'voice' | null = voiceFile().exists ? 'voice' : installedModel();
      if (!media || !kind) throw new TranscribeError('Speech model not installed');
      const n = await media.decodePcm(audioUri, wav.uri, 0, 0, 'wav');
      if (!n) return '';
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { initWhisper, toggleNativeLog } = require('whisper.rn/index') as WhisperModule;
      if (!nativeLogRouted) {
        nativeLogRouted = true;
        await toggleNativeLog(true).catch(() => {});
      }
      if (!ctx || ctx.kind !== kind) {
        const old = ctx;
        ctx = null;
        await old?.context.release().catch(() => {});
        const file = kind === 'voice' ? voiceFile() : modelFile(kind);
        ctx = { kind, context: await initWhisper({ filePath: path(file) }) };
      }
      const res = await runJob(
        ctx.context.transcribe(path(wav), { language: 'en', prompt, temperatureInc: 0, bestOf: 1 }),
      );
      return res.segments
        .map((s) => s.text.replace(NOTE_EDGES, '').trim())
        .filter((t) => t && !ANNOTATION.test(t))
        .join(' ')
        .trim();
    } finally {
      running = null;
      if (wav.exists) wav.delete();
      // Keep the model loaded for a follow-up command, then give the memory back.
      voiceRelease = setTimeout(() => void releaseSpeechModel(), 60_000);
    }
  });
  queue = run.catch(() => undefined);
  return run;
}
