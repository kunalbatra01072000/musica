import { type NativeModule, requireOptionalNativeModule } from 'expo';

type Events = {
  onUpload(e: { name: string; uri: string; size: number }): void;
  /** iOS: Siri ran a musica shortcut; call takeSiriCommand(). */
  onSiri(): void;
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
  /** iOS only: the pending Siri command (and clears it), or null. */
  takeSiriCommand?(): Record<string, string> | null;
}

/** modules/musica-media. Null in Jest and in builds made before the module existed. */
export const MusicaMedia = requireOptionalNativeModule<MusicaMediaModule>('MusicaMedia');
