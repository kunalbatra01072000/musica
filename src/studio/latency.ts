import { File, Paths } from 'expo-file-system';

import { openDb } from '../db/client';
import { getSetting, setSetting } from '../db/repos/settings';
import { MusicaMedia } from '../native/media';
import type { StudioRoute } from '../native/studio';

/**
 * Timing check per output: musica plays clicks and listens through the mic (on headphones, you
 * clap along), measures how late they come back, and uses that delay to line up takes sung on
 * that output. Kept per route: the phone speaker, wired headphones, and each Bluetooth device.
 */

const KEY = 'studio.latency';
const RATE = 44100;
/** Clicks once a second: further apart than any delay searched for, so they can't be confused. */
export const CLICK_TIMES = [1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5, 8.5, 9.5];
export const CHECK_SECONDS = 11;

export interface RouteLatency {
  ms: number;
  /** When it was measured (ms since 1970). */
  at: number;
  /** What the route is called ("Speaker", "AirPods Pro"). */
  label: string;
}

/** The route's key and name: Bluetooth devices by name where the phone tells it. */
export function routeId(
  route: Pick<StudioRoute, 'headphones' | 'bluetooth'>,
  outputName?: string | null,
): { key: string; label: string } {
  if (route.bluetooth) {
    const name = outputName?.trim();
    return name
      ? { key: `bluetooth:${name.toLowerCase()}`, label: name }
      : { key: 'bluetooth', label: 'Bluetooth' };
  }
  if (route.headphones) return { key: 'wired', label: 'Headphones' };
  return { key: 'speaker', label: 'Phone speaker' };
}

/** The output's name, where the phone tells it (iOS); else null. */
export function outputName(): string | null {
  try {
    return MusicaMedia?.audioRoute?.().outputs[0]?.name ?? null;
  } catch {
    return null;
  }
}

/**
 * A mono 16-bit WAV of short clicks (a 2 kHz tone burst with a fast decay) at `times` seconds:
 * sharp onsets that are easy to find again in what the mic heard.
 */
export function clickTrackWav(seconds: number, times: number[], rate = RATE): Uint8Array {
  const n = Math.round(seconds * rate);
  const pcm = new Int16Array(n);
  const len = Math.round(0.03 * rate);
  for (const t of times) {
    const o = Math.round(t * rate);
    for (let i = 0; i < len && o + i < n; i++) {
      const env = Math.exp(-i / (0.006 * rate));
      pcm[o + i] = Math.round(0.8 * 32767 * env * Math.sin((2 * Math.PI * 2000 * i) / rate));
    }
  }
  const out = new Uint8Array(44 + n * 2);
  const v = new DataView(out.buffer);
  const str = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  str(0, 'RIFF');
  v.setUint32(4, 36 + n * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, n * 2, true);
  out.set(new Uint8Array(pcm.buffer), 44);
  return out;
}

/** Writes the click track to the cache (once) and returns its file. */
export function clickTrackFile(): File {
  const f = new File(Paths.cache, 'musica-clicks.wav');
  if (!f.exists) f.write(clickTrackWav(CHECK_SECONDS, CLICK_TIMES));
  return f;
}

export async function loadLatencies(): Promise<Record<string, RouteLatency>> {
  return getSetting<Record<string, RouteLatency>>(await openDb(), KEY, {});
}

export async function saveLatency(key: string, value: RouteLatency | null): Promise<void> {
  const all = await loadLatencies();
  if (value) all[key] = value;
  else delete all[key];
  await setSetting(await openDb(), KEY, all);
}

/** The measured delay for this output, if it was checked (else null: use what the phone reports). */
export async function measuredLatency(route: StudioRoute | null): Promise<number | null> {
  if (!route) return null;
  const all = await loadLatencies();
  return all[routeId(route, outputName()).key]?.ms ?? null;
}

/** A plausible measurement: outputs add 0–500 ms; anything else is a misheard clap. */
export const plausibleLatency = (ms: number | null): ms is number =>
  ms !== null && ms >= 0 && ms <= 600;
