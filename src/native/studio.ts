import { type NativeModule, requireOptionalNativeModule } from 'expo';

/** Mix settings shared by the live engine and the recording renderer (all 0..1 unless noted). */
export interface StudioMix {
  /** Instrumental level. */
  music: number;
  /** Original singer ("guide vocal") level. */
  guide: number;
  /** Your voice level (monitoring live; the take in renders). */
  voice: number;
  echo: number;
  reverb: number;
  /** Key change in semitones (-12..12); tempo is unchanged. */
  key: number;
  /** Live engine only: playback speed 0.5..1 without changing pitch (builds with `liveFeatures` "speed"). */
  speed?: number;
}

export interface StudioTick {
  /** Song position in seconds. */
  position: number;
  playing: boolean;
  /** Detected singing pitch in Hz (0 when silent / unvoiced). */
  pitch: number;
  /** Mic level 0..1. */
  level: number;
}

export interface StudioRoute {
  /** Wired or USB headphones: live monitoring is safe and fast. */
  headphones: boolean;
  bluetooth: boolean;
  /** Estimated output + input latency in ms (used to line the voice up with the music). */
  latencyMs: number;
}

type Events = {
  onSeparateProgress(e: { progress: number }): void;
  onRemixProgress(e: { progress: number }): void;
  onVideoProgress(e: { progress: number }): void;
  onChordsProgress(e: { progress: number }): void;
  /** Tuner mic: the latest 1024 samples at `rate` (about 24 kHz). */
  onTunerFrame(e: { samples: number[]; rate: number }): void;
  onTick(e: StudioTick): void;
  /** The song reached its end. */
  onEnded(): void;
  /** An alarm, a call or another app took the audio: playback stopped. */
  onInterrupted(): void;
};

declare class MusicaStudioModule extends NativeModule<Events> {
  /**
   * Splits a song with the vocal model: writes `vocals.m4a` and `instrumental.m4a` (song minus
   * vocals) into `outDir`. Progress arrives as onSeparateProgress events.
   */
  separate(
    input: string,
    outDir: string,
    modelPath: string,
  ): Promise<{ vocals: string; instrumental: string; duration: number }>;
  cancelSeparation(): void;
  /** Pitch (Hz, 0 = unvoiced) of a vocal recording every `hopMs`. */
  pitchTrack(input: string, hopMs: number): Promise<number[]>;

  /** Loads a prepared song into the live engine (paused at 0). */
  load(instrumental: string, vocals: string): Promise<{ duration: number }>;
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  setMix(mix: StudioMix): void;
  /** Hear yourself live (only honoured with wired/USB headphones). */
  setMonitor(on: boolean): void;
  route(): StudioRoute;
  /** Starts recording the mic to `outPath` (.m4a) from the current song position. */
  startRecording(outPath: string): Promise<void>;
  /** Stops; `songStart` is the song position the take starts at, `latencyMs` the delay to remove. */
  stopRecording(): Promise<{
    path: string;
    songStart: number;
    duration: number;
    latencyMs: number;
  }>;
  unload(): void;

  /** Offline mix of a take with the song (key, levels, effects) into an .m4a. */
  render(opts: {
    instrumental: string;
    vocals: string;
    voice: string;
    out: string;
    mix: StudioMix;
    /** Song position where the take starts, seconds. */
    songStart: number;
    /** Voice shift in ms (positive = earlier) for latency and the user's timing tweak. */
    offsetMs: number;
    /**
     * The stretch of the song to mix (song seconds); by default from the take's start to just
     * after it. Only honoured when `renderSpan` is true.
     */
    spanFrom?: number;
    spanTo?: number;
  }): Promise<{ path: string; duration: number }>;
  /** render() takes spanFrom / spanTo (builds with vocal layering). */
  readonly renderSpan?: boolean;
  /**
   * What renderMix understands beyond the first remixes: "tape" (brake / spin-back clips),
   * "reverb" (a reverb send), "crackle" (vinyl crackle FX), "spanCache". Missing in older builds.
   */
  readonly mixFeatures?: string[];

  /** Asks to show notifications (iOS prompt; Android reports the current permission). */
  requestNotifications(): Promise<boolean>;
  /** Shows a local notification now. */
  notify(title: string, body: string): void;

  /**
   * Renders a remix plan (src/remix/plan.ts, with absolute file URIs) to an .m4a. Progress arrives
   * as onRemixProgress events. Missing in builds made before remixes.
   */
  renderMix?(planJson: string, outPath: string): Promise<{ path: string; duration: number }>;
  cancelRemix?(): void;
  /**
   * Lyric video: renders src/studio/video.ts's spec to a 9:16 H.264 MP4 with the recording's
   * audio. Progress arrives as onVideoProgress events. Missing in builds made before it.
   */
  renderVideo?(specJson: string, outPath: string): Promise<{ path: string; duration: number }>;
  /**
   * Guitar mode: a constant-Q spectrogram of the song and, with `modelPath`, the BTC chord model's
   * probabilities (25 classes: C, Cm, C#, C#m … B, Bm, no chord) per frame; without it, 12-bin
   * chroma for the template fallback. Writes frames × classes float32 to `outPath`. Progress as
   * onChordsProgress events. Missing in builds made before Guitar mode.
   */
  analyzeChords?(
    input: string,
    outPath: string,
    modelPath: string | null,
  ): Promise<{ frames: number; classes: number; hop: number }>;
  cancelChords?(): void;
  /** Live engine extras: "speed" (setMix speed). Missing in builds before Guitar practice. */
  readonly liveFeatures?: string[];
  /**
   * Starts streaming the mic for the tuner (onTunerFrame). Uses the loaded engine's mic when it has
   * one; otherwise opens its own (needs the mic permission). Missing in builds before the tuner.
   */
  startTuner?(): Promise<{ shared: boolean }>;
  stopTuner?(): void;
  cancelVideo?(): void;
  /** A square JPEG cover from up to four artworks. */
  collage?(paths: string[], outPath: string): Promise<string>;
}

/** modules/musica-studio. Null in Jest and in builds without it. */
export const MusicaStudio = requireOptionalNativeModule<MusicaStudioModule>('MusicaStudio');
