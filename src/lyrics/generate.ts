import { Directory, File, Paths } from 'expo-file-system';

import { openDb } from '../db/client';
import type { TrackRow } from '../db/repos/library';
import { setLyrics } from '../db/repos/lyrics';
import { absUri } from '../lib/paths';
import { MusicaMedia } from '../native/media';
import { bumpLibrary } from '../store/library';
import { type EditLine, toLrc } from './editor';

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
      maxLen?: number;
      tokenTimestamps?: boolean;
      onProgress?: (percent: number) => void;
    },
  ): {
    stop: () => Promise<void>;
    promise: Promise<{ segments: { text: string; t0: number; t1: number }[]; isAborted?: boolean }>;
  };
  release(): Promise<void>;
}
interface WhisperModule {
  initWhisper(options: { filePath: string }): Promise<WhisperContext>;
}
let ctx: { kind: ModelKind; context: WhisperContext } | null = null;
let current: { stop: () => Promise<void> } | null = null;

export const cancelGeneration = () => void current?.stop();

/** Thrown by transcribeTrack; the message says which step failed. */
export class TranscribeError extends Error {}

/** The transcription was stopped (Stop button, or a song you asked for took over); nothing saved. */
export class TranscribeCancelled extends Error {}

/** Whose job is running: a song you asked for, or the background generator. */
export type TranscribeOwner = 'manual' | 'auto';

let queue: Promise<unknown> = Promise.resolve();
let running: TranscribeOwner | null = null;

/** True while a background job transcribes. */
export const autoTranscribing = () => running === 'auto';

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

/** Decodes `audioUri` and runs Whisper on it; segment times are in 10 ms units. */
async function whisperRun(
  audioUri: string,
  options: { maxLen?: number; tokenTimestamps?: boolean },
  onProgress?: (f: number) => void,
): Promise<Segment[]> {
  const media = MusicaMedia;
  const kind = installedModel();
  if (!media || !kind) throw new TranscribeError('Speech model not installed');
  const wav = new File(Paths.cache, 'lyrics.wav');
  try {
    onProgress?.(0.02);
    await step("Couldn't read the song", async () => {
      const samples = await media.decodePcm(audioUri, wav.uri, 0, 0, 'wav');
      if (!samples) throw new Error('no audio found');
    });
    const context = await step("Couldn't load the speech model", async () => {
      // Required lazily: the native module loads on import.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { initWhisper } = require('whisper.rn/index') as WhisperModule;
      if (!ctx || ctx.kind !== kind) {
        const old = ctx;
        ctx = null;
        await old?.context.release().catch(() => {});
        ctx = { kind, context: await initWhisper({ filePath: modelFile(kind).uri.replace(/^file:\/\//, '') }) };
      }
      return ctx.context;
    });
    const res = await step('Transcription failed', async () => {
      const job = context.transcribe(wav.uri.replace(/^file:\/\//, ''), {
        language: 'auto',
        // Without a hint Whisper often hears a whole song as "[MUSIC PLAYING]"; music notes as the
        // prompt make it transcribe the singing (in any language).
        prompt: '♪ ♪ ♪',
        ...options,
        onProgress: (p: number) => onProgress?.(0.05 + (p / 100) * 0.95),
      });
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
      }
      if (out.isAborted) throw new TranscribeCancelled('Stopped');
      return out;
    });
    return res.segments;
  } finally {
    current = null;
    if (wav.exists) wav.delete();
  }
}

async function transcribeNow(t: TrackRow, onProgress?: (f: number) => void): Promise<number> {
  const segments = await whisperRun(absUri(t.filePath)!, {}, onProgress);
  const lines = segmentsToLines(segments);
  if (lines.length) {
    await setLyrics(await openDb(), t.id, 'generated', toLrc(lines, { title: t.title, artist: t.artist, album: t.album }));
    bumpLibrary();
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
      const segments = await whisperRun(audioUri, { maxLen: 1, tokenTimestamps: true }, onProgress);
      return segments
        .map((sg) => [sg.t0 / 100, sg.t1 / 100, sg.text.replace(/[\u266a\u266b]/g, '').trim()] as [number, number, string])
        .filter(([, , w]) => /[\p{L}\p{N}]/u.test(w) && !/^[[(*{]/.test(w));
    } finally {
      running = null;
    }
  });
  queue = run.catch(() => undefined);
  return run;
}
