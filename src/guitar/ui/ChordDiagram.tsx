import { StyleSheet, Text, View } from 'react-native';

import { chordName } from '../chords';
import { baseFret, type Shape } from '../shapes';

const STRINGS = 6;
const FRETS = 4;

/**
 * A chord diagram: strings left (low E) to right (high e), frets downwards, dots with finger
 * numbers, × for muted and ○ for open strings, a bar for barre chords and the starting fret when
 * it isn't the first.
 */
export function ChordDiagram({
  shape,
  width = 96,
  color = '#fff',
  accent = '#FFD54A',
  showName = true,
}: {
  shape: Shape;
  width?: number;
  color?: string;
  accent?: string;
  showName?: boolean;
}) {
  const base = baseFret(shape);
  const gap = width / (STRINGS - 1);
  const fretH = gap * 1.25;
  const dot = Math.max(10, gap * 0.78);
  const height = fretH * FRETS;
  const x = (s: number) => s * gap;
  const y = (fret: number) => (fret - base + 0.5) * fretH;
  const name = chordName(shape.chord);
  const onBarre = (s: number, f: number) =>
    !!shape.barre && f === shape.barre.fret && s >= shape.barre.from && s <= shape.barre.to;
  return (
    <View
      style={{ width: width + dot, alignItems: 'center' }}
      accessible
      accessibilityLabel={`${name} chord: ${shape.frets.map((f) => (f < 0 ? 'x' : String(f))).join(' ')}`}
    >
      {showName && <Text style={[styles.name, { color, fontSize: width * 0.22 }]}>{name}</Text>}
      <View style={{ width, height: dot * 0.9, marginBottom: 2 }}>
        {shape.frets.map((f, s) =>
          f <= 0 ? (
            <Text
              key={s}
              style={[
                styles.mark,
                {
                  color,
                  left: x(s) - dot / 2,
                  width: dot,
                  fontSize: dot * 0.7,
                  lineHeight: dot * 0.9,
                },
              ]}
            >
              {f < 0 ? '×' : '○'}
            </Text>
          ) : null,
        )}
      </View>
      <View style={{ width, height }}>
        {base === 1 ? (
          <View style={[styles.nut, { backgroundColor: color, width }]} />
        ) : (
          <Text
            style={[
              styles.fretNo,
              { color, left: -dot * 1.2, top: fretH * 0.2, fontSize: dot * 0.65 },
            ]}
          >
            {base}
          </Text>
        )}
        {Array.from({ length: FRETS + 1 }, (_, i) => (
          <View
            key={`f${i}`}
            style={[styles.fret, { top: i * fretH, width, backgroundColor: color }]}
          />
        ))}
        {Array.from({ length: STRINGS }, (_, s) => (
          <View
            key={`s${s}`}
            style={[styles.string, { left: x(s), height, backgroundColor: color }]}
          />
        ))}
        {shape.barre && (
          <View
            style={{
              position: 'absolute',
              left: x(shape.barre.from) - dot / 2,
              width: x(shape.barre.to) - x(shape.barre.from) + dot,
              top: y(shape.barre.fret) - dot / 2,
              height: dot,
              borderRadius: dot / 2,
              backgroundColor: accent,
            }}
          />
        )}
        {shape.frets.map((f, s) =>
          f > 0 && !onBarre(s, f) ? (
            <View
              key={`d${s}`}
              style={[
                styles.dot,
                {
                  left: x(s) - dot / 2,
                  top: y(f) - dot / 2,
                  width: dot,
                  height: dot,
                  borderRadius: dot / 2,
                  backgroundColor: accent,
                },
              ]}
            >
              {shape.fingers[s] ? (
                <Text style={{ color: '#000', fontSize: dot * 0.6, fontWeight: '700' }}>
                  {shape.fingers[s]}
                </Text>
              ) : null}
            </View>
          ) : null,
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  name: { fontWeight: '800', marginBottom: 4 },
  mark: { position: 'absolute', textAlign: 'center', top: 0 },
  nut: { position: 'absolute', top: -2, height: 4, borderRadius: 1 },
  fretNo: { position: 'absolute', fontWeight: '700' },
  fret: { position: 'absolute', left: 0, height: 2, opacity: 0.6 },
  string: { position: 'absolute', top: 0, width: 2, opacity: 0.8 },
  dot: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
});
