import { type NativeModule, requireOptionalNativeModule } from 'expo';

type Events = {
  onUpload(e: { name: string; uri: string; size: number }): void;
};

declare class MusicaMediaModule extends NativeModule<Events> {
  /**
   * Decodes [start, start + duration) seconds (duration <= 0: to the end) to 16 kHz mono and writes
   * raw float32 ("f32") or 16-bit WAV ("wav") to `outPath`. Resolves with the sample count.
   */
  decodePcm(
    uri: string,
    outPath: string,
    start: number,
    duration: number,
    format: 'f32' | 'wav',
  ): Promise<number>;
  lanAddress(): string | null;
  /**
   * Remix analysis features of a 16 kHz mono f32 file (see Features.kt / analyze.ts
   * parseFeatures) written to `outPath`. Missing in builds made before remixes.
   */
  remixFeatures?(pcmPath: string, outPath: string): Promise<number>;
  startServer(
    port: number,
    dir: string,
    page: string,
  ): Promise<{ ip?: string | null; port: number }>;
  stopServer(): void;
  setKeepAwake(on: boolean): void;
  /**
   * iOS: puts the `.playback` session on the long-form route-sharing policy (AirPlay to TVs and
   * speakers) and keeps it there whenever the category returns to `.playback`. Recording
   * categories are left alone. True when applied. Missing on Android and in builds before AirPlay.
   */
  enableLongFormAudio?(): boolean;
  /** iOS: the audio session's category, route-sharing policy and current outputs (diagnostics). */
  audioRoute?(): {
    category: string;
    policy: string;
    outputs: { type: string; name: string }[];
  };
}

/** modules/musica-media. Null in Jest and in builds made before the module existed. */
export const MusicaMedia = requireOptionalNativeModule<MusicaMediaModule>('MusicaMedia');
