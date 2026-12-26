import type { IconName } from '../ui/primitives';

/** Echo and reverb settings for your voice, picked with one tap in Mix. */
export interface VocalPreset {
  id: string;
  label: string;
  icon: IconName;
  echo: number;
  reverb: number;
}

export const VOCAL_PRESETS: VocalPreset[] = [
  { id: 'natural', label: 'Natural', icon: 'leaf-outline', echo: 0, reverb: 0.1 },
  { id: 'studio', label: 'Studio', icon: 'mic-outline', echo: 0, reverb: 0.3 },
  { id: 'stage', label: 'Stage', icon: 'sparkles-outline', echo: 0.15, reverb: 0.6 },
  { id: 'echo', label: 'Echo', icon: 'repeat', echo: 0.5, reverb: 0.25 },
  { id: 'hall', label: 'Big hall', icon: 'business-outline', echo: 0.1, reverb: 0.9 },
  { id: 'dry', label: 'Dry', icon: 'water-outline', echo: 0, reverb: 0 },
];

const close = (a: number, b: number) => Math.abs(a - b) < 0.02;

/** The preset these effect levels are (null: your own mix). */
export function presetOf(fx: { echo: number; reverb: number }): VocalPreset | null {
  return VOCAL_PRESETS.find((p) => close(p.echo, fx.echo) && close(p.reverb, fx.reverb)) ?? null;
}

/** The mix with a preset's effects; levels and key stay as they are. */
export const withPreset = <T extends { echo: number; reverb: number }>(mix: T, p: VocalPreset): T => ({
  ...mix,
  echo: p.echo,
  reverb: p.reverb,
});
