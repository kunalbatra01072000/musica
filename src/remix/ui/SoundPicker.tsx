import { type Sound, SOUNDS } from '../sound';
import { OptionRow } from './OptionRow';

export type SoundChoice = Sound | 'original';

/** Sound: as recorded, or Slowed + reverb / Sped up (these change pitch) / Lo-fi. */
export function SoundPicker({
  value,
  onChange,
}: {
  value: SoundChoice;
  onChange: (s: SoundChoice) => void;
}) {
  const s = value === 'original' ? null : SOUNDS[value];
  return (
    <OptionRow
      label="Sound"
      value={value}
      onChange={onChange}
      options={[
        {
          value: 'original',
          label: 'Original',
          hint: 'songs in their own key',
          icon: 'musical-note-outline',
        },
        {
          value: 'slowed',
          label: SOUNDS.slowed.label,
          hint: SOUNDS.slowed.hint,
          icon: 'moon-outline',
        },
        {
          value: 'spedup',
          label: SOUNDS.spedup.label,
          hint: SOUNDS.spedup.hint,
          icon: 'speedometer-outline',
        },
        { value: 'lofi', label: SOUNDS.lofi.label, hint: SOUNDS.lofi.hint, icon: 'cafe-outline' },
      ]}
      note={
        s?.changesPitch
          ? `Changes pitch: everything plays ${s.speed < 1 ? 'slower and lower' : 'faster and higher'}, like a record at the wrong speed. Other remixes always keep songs in their key.`
          : s
            ? 'Same pitch: muffled highs, a little room and vinyl crackle.'
            : undefined
      }
    />
  );
}

export const soundOf = (s: SoundChoice): Sound | undefined => (s === 'original' ? undefined : s);
