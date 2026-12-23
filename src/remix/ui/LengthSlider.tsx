import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { haptic, Txt } from '../../ui/primitives';
import { Slider } from '../../ui/Slider';
import { type LengthStop, lengthStopsAsync } from '../length';

/**
 * Remix length for the songs picked: a slider that snaps to whole minutes ("Under 1 min",
 * "About 3 min"), from the shortest remix these songs make to the longest. The lengths are worked
 * out by planning stand-ins for the songs, once taps settle, without holding up the screen.
 */
export function LengthSlider({
  durations,
  scale,
  onChange,
}: {
  durations: number[];
  scale: number;
  onChange: (scale: number) => void;
}) {
  const key = durations.join(',');
  const [stops, setStops] = useState<LengthStop[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      void lengthStopsAsync(key.split(',').map(Number), () => cancelled).then(
        (s) => s && !cancelled && setStops(s),
      );
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key]);
  if (!stops) return <View style={styles.placeholder} />;
  if (stops.length < 2) return null;
  const index = stops.reduce(
    (best, s, i) =>
      Math.abs(Math.log(s.scale / scale)) < Math.abs(Math.log(stops[best]!.scale / scale))
        ? i
        : best,
    0,
  );
  const last = stops.length - 1;
  const pick = (v: number) => {
    const i = Math.round(v * last);
    if (i !== index) {
      haptic.tap();
      onChange(stops[i]!.scale);
    }
  };
  return (
    <View style={styles.wrap}>
      <View style={styles.head}>
        <Txt variant="callout" style={{ fontWeight: '600' }}>
          Length
        </Txt>
        <Txt variant="callout" tone="accent" style={{ fontWeight: '600' }}>
          {stops[index]!.label}
        </Txt>
      </View>
      <Slider
        value={index / last}
        steps={stops.length}
        onChange={pick}
        onDone={pick}
        accessibilityLabel={`Remix length, ${stops[index]!.label}`}
      />
      <View style={styles.head}>
        <Txt variant="caption" tone="tertiary">
          {stops[0]!.label.replace('About ', '')}
        </Txt>
        <Txt variant="caption" tone="tertiary">
          {stops[last]!.label.replace('About ', '')}
        </Txt>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 2 },
  placeholder: { height: 70 },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
});
