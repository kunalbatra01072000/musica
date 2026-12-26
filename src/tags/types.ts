export interface Picture {
  mime: string;
  data: Uint8Array;
}

export interface RawTags {
  title?: string;
  artist?: string;
  album?: string;
  albumArtist?: string;
  genres: string[];
  trackNo?: number;
  trackTotal?: number;
  discNo?: number;
  discTotal?: number;
  year?: number;
  composer?: string;
  comment?: string;
  lyrics?: string;
  picture?: Picture;
  /** seconds */
  duration?: number;
  /** kbps */
  bitrate?: number;
  sampleRate?: number;
  channels?: number;
  /** ReplayGain tags (dB), for volume levelling. */
  replayGain?: { track?: number; album?: number };
}

export const emptyTags = (): RawTags => ({ genres: [] });

export type AudioFormat = 'mp3' | 'm4a' | 'aac' | 'flac' | 'wav';

export const EXT_FORMAT: Record<string, AudioFormat> = {
  mp3: 'mp3',
  m4a: 'm4a',
  m4b: 'm4a',
  mp4: 'm4a',
  aac: 'aac',
  flac: 'flac',
  wav: 'wav',
  wave: 'wav',
};

export function extOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i >= 0 ? name.slice(i + 1).toLowerCase() : '';
}

export function formatFromName(name: string): AudioFormat | undefined {
  return EXT_FORMAT[extOf(name)];
}

/** Parses "3", "3/12", " 03 " into numbers. */
export function parsePair(v: string | undefined): [number | undefined, number | undefined] {
  if (!v) return [undefined, undefined];
  const [a, b] = v.split('/');
  const n = parseInt(a ?? '', 10);
  const t = parseInt(b ?? '', 10);
  return [Number.isFinite(n) && n > 0 ? n : undefined, Number.isFinite(t) && t > 0 ? t : undefined];
}

export function parseYear(v: string | undefined): number | undefined {
  const m = v?.match(/(\d{4})/);
  if (!m) return undefined;
  const y = parseInt(m[1]!, 10);
  return y > 1000 && y < 3000 ? y : undefined;
}

/** Splits multi-value genre strings ("Rock; Pop", NUL-separated) and de-duplicates. */
export function splitGenres(values: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of values) {
    for (const part of v.split(/[;\u0000]/)) {
      const g = part.trim();
      if (g && !seen.has(g.toLowerCase())) {
        seen.add(g.toLowerCase());
        out.push(g);
      }
    }
  }
  return out;
}

/** ReplayGain "-6.48 dB" to -6.48 (null when it isn't a number). */
export function parseGainDb(v: string | undefined | null): number | null {
  const m = v?.trim().match(/^([+-]?\d+(?:\.\d+)?)\s*(?:db)?$/i);
  if (!m) return null;
  const g = parseFloat(m[1]!);
  return Number.isFinite(g) && Math.abs(g) < 60 ? g : null;
}
