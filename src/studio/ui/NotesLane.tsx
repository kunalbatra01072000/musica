import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import type { MelodyNote } from '../../db/repos/studio';
import { useLive } from '../live';
import { hzToMidi } from '../melody';
import { noteAt, pitchDistance } from '../scoring';

const PX_PER_SEC = 110;
const HEIGHT = 150;
const PLAYHEAD = 0.28;
const TRAIL = 45;

type TrailPoint = { t: number; midi: number; on: boolean | null };

/**
 * Notes checker lane: the song's melody scrolls past the playhead as bars; your voice is drawn as
 * dots (green when on pitch). Singing in another octave counts, so your voice is shown folded
 * onto the melody's octave.
 */
export function NotesLane({
  melody,
  keyShift,
  width,
  accent,
}: {
  melody: MelodyNote[];
  keyShift: number;
  width: number;
  accent: string;
}) {
  const pos = useSharedValue(0);
  const range = useMemo(() => {
    if (!melody.length) return { lo: 55, hi: 75 };
    let lo = Infinity;
    let hi = -Infinity;
    for (const n of melody) {
      lo = Math.min(lo, n[2]);
      hi = Math.max(hi, n[2]);
    }
    return { lo: lo - 2, hi: Math.max(hi + 2, lo + 10) };
  }, [melody]);
  // Bars sit at the melody's own height; the key shift moves your voice relative to them.
  const y = (midi: number) => {
    const f = Math.min(1, Math.max(0, (midi - range.lo) / (range.hi - range.lo)));
    return (1 - f) * (HEIGHT - 12) + 1;
  };

  // Notes around the playhead; refreshed every 2 s of song time.
  const bucket = useLive((s) => Math.floor(s.position / 2));
  const visible = useMemo(() => {
    const from = bucket * 2 - 4;
    const to = bucket * 2 + 4 + width / PX_PER_SEC;
    return melody.filter((n) => n[1] >= from && n[0] <= to);
  }, [bucket, melody, width]);

  // Your voice: the last few samples, redrawn with each tick.
  const buffer = useRef<TrailPoint[]>([]);
  const [trail, setTrail] = useState<TrailPoint[]>([]);
  useEffect(
    () =>
      useLive.subscribe((s, prev) => {
        pos.set(withTiming(s.position, { duration: 40, easing: Easing.linear }));
        let points = buffer.current;
        if (s.position < prev.position - 0.5) points = [];
        if (!s.playing || s.position === prev.position) {
          buffer.current = points;
          return;
        }
        if (s.pitch > 0) {
          const midi = hzToMidi(s.pitch) - keyShift;
          const note = noteAt(melody, s.position);
          // Fold onto the note's octave so singing an octave lower still lines up.
          const shown = note ? note[2] + pitchDistance(midi, note[2]) : midi;
          points = [...points, { t: s.position, midi: shown, on: s.onPitch }];
        }
        points = points.filter((p) => s.position - p.t < 2.5).slice(-TRAIL);
        buffer.current = points;
        setTrail(points);
      }),
    [melody, keyShift, pos],
  );

  const playheadX = width * PLAYHEAD;
  const scroller = useAnimatedStyle(() => ({
    transform: [{ translateX: playheadX - pos.get() * PX_PER_SEC }],
  }));
  const current = useLive((s) => noteAt(melody, s.position));
  const onPitch = useLive((s) => s.onPitch);

  return (
    <View style={[styles.lane, { width }]}>
      {[0.25, 0.5, 0.75].map((f) => (
        <View key={f} style={[styles.grid, { top: HEIGHT * f }]} />
      ))}
      <Animated.View style={[StyleSheet.absoluteFill, scroller]}>
        {visible.map((n) => (
          <View
            key={`${n[0]}-${n[2]}`}
            style={[
              styles.note,
              {
                left: n[0] * PX_PER_SEC,
                width: Math.max(6, (n[1] - n[0]) * PX_PER_SEC - 2),
                top: y(n[2]),
                backgroundColor:
                  current === n ? (onPitch ? '#34C759' : accent) : 'rgba(255,255,255,0.28)',
              },
            ]}
          />
        ))}
        {trail.map((p, i, all) => (
          <View
            key={i}
            style={[
              styles.dot,
              {
                left: p.t * PX_PER_SEC - 3,
                top: y(p.midi) + 2,
                backgroundColor: p.on ? '#34C759' : 'rgba(255,255,255,0.85)',
                opacity: 0.35 + (0.65 * (i + 1)) / all.length,
              },
            ]}
          />
        ))}
      </Animated.View>
      <View style={[styles.playhead, { left: playheadX }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  lane: {
    height: HEIGHT,
    overflow: 'hidden',
    backgroundColor: 'rgba(0,0,0,0.18)',
    borderRadius: 18,
  },
  grid: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255,255,255,0.08)',
  },
  note: { position: 'absolute', height: 10, borderRadius: 5 },
  dot: { position: 'absolute', width: 6, height: 6, borderRadius: 3 },
  playhead: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 2,
    backgroundColor: 'rgba(255,255,255,0.7)',
  },
});
