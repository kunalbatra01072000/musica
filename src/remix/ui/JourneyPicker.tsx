import { CADENCES, type Journey } from '../plan';
import { OptionRow } from './OptionRow';

export type JourneyChoice = Journey | 'classic';

/** Journey (the mix's shape over time) and, for a workout, the running cadence. */
export function JourneyPicker({
  journey,
  cadence,
  onJourney,
  onCadence,
}: {
  journey: JourneyChoice;
  cadence: number;
  onJourney: (j: JourneyChoice) => void;
  onCadence: (c: number) => void;
}) {
  return (
    <>
      <OptionRow
        label="Journey"
        value={journey}
        onChange={onJourney}
        options={[
          {
            value: 'classic',
            label: 'Classic',
            hint: 'warm up, peak, ease off',
            icon: 'pulse-outline',
          },
          {
            value: 'workout',
            label: 'Workout',
            hint: 'warm-up, a run at your cadence, cool-down',
            icon: 'walk-outline',
          },
          { value: 'party', label: 'Party', hint: 'an early, long peak', icon: 'flame-outline' },
          {
            value: 'sleep',
            label: 'Wind-down',
            hint: 'calmer and slower, fading away',
            icon: 'moon-outline',
          },
        ]}
        note={
          journey === 'workout'
            ? 'Songs go in tempo order and ride toward the pace (up to 6% faster or slower, same key).'
            : journey === 'sleep'
              ? 'Long, smooth blends, quieter and darker as it goes, and a slow fade at the end.'
              : journey === 'party'
                ? 'Builds fast and stays up, with energy-boost key lifts and more risers.'
                : undefined
        }
      />
      {journey === 'workout' && (
        <OptionRow
          label="Cadence"
          value={String(cadence)}
          onChange={(v) => onCadence(Number(v))}
          options={CADENCES.map((c) => ({
            value: String(c),
            label: `${c} steps/min`,
            hint: c <= 150 ? 'brisk walk / easy jog' : c >= 175 ? 'fast run' : 'run',
            icon: 'footsteps-outline' as const,
          }))}
        />
      )}
    </>
  );
}
