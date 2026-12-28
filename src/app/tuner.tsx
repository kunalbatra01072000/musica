import { Ionicons } from '@expo/vector-icons';
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from 'expo-audio';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { AppState, Linking, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { openDb } from '@/db/client';
import { getSetting, setSetting } from '@/db/repos/settings';
import {
  A4_DEFAULT,
  A4_MAX,
  A4_MIN,
  detectPitch,
  FrameBuffer,
  IN_TUNE_CENTS,
  midiHz,
  noteOf,
  tunerStart,
  tunerStep,
  type TunerState,
  TUNINGS,
  tuningLabel,
} from '@/guitar/tuner';
import { userMessage } from '@/lib/errors';
import { MusicaStudio } from '@/native/studio';
import { pause as pausePlayer, restoreAudioMode } from '@/player/engine';
import { radius, space } from '@/theme/tokens';
import { Button, haptic, IconButton, Txt } from '@/ui/primitives';
import { SheetHost, showActions } from '@/ui/sheets';

const GREEN = '#34C759';
const ACCENT = '#FFD54A';
const RANGE = 50;

type Mic = 'checking' | 'ask' | 'denied' | 'on' | 'error';

/** A 6-string guitar tuner: auto or one string at a time, a few tunings, A4 430–450 Hz. */
export default function TunerScreen() {
  const insets = useSafeAreaInsets();
  // Opened over Guitar mode: that screen owns the audio session and hands it back when it closes.
  const { from } = useLocalSearchParams<{ from?: string }>();
  const overGuitar = from === 'guitar';
  const [mic, setMic] = useState<Mic>('checking');
  const [error, setError] = useState('');
  const [tuningId, setTuningId] = useState(TUNINGS[0]!.id);
  const [a4, setA4] = useState(A4_DEFAULT);
  const [manual, setManual] = useState<number | null>(null);
  const [reading, setReading] = useState<TunerState>(tunerStart);
  const [tuned, setTuned] = useState<Set<number>>(new Set());
  const tuning = TUNINGS.find((t) => t.id === tuningId) ?? TUNINGS[0]!;
  const opts = useRef({ tuning, a4, manual });
  useEffect(() => {
    opts.current = { tuning, a4, manual };
  }, [tuning, a4, manual]);

  // Saved choices.
  useEffect(() => {
    void (async () => {
      const db = await openDb();
      const t = await getSetting<string>(db, 'tuner.tuning', TUNINGS[0]!.id);
      const a = await getSetting<number>(db, 'tuner.a4', A4_DEFAULT);
      if (TUNINGS.some((x) => x.id === t)) setTuningId(t);
      if (a >= A4_MIN && a <= A4_MAX) setA4(a);
    })();
  }, []);
  const save = (key: string, v: unknown) => void openDb().then((db) => setSetting(db, key, v));

  // The mic: asked for here, in context, the first time.
  useEffect(() => {
    void (async () => {
      const p = await getRecordingPermissionsAsync().catch(() => null);
      if (p?.granted) setMic('on');
      else setMic(p && !p.canAskAgain ? 'denied' : 'ask');
    })();
  }, []);

  const allow = async () => {
    const p = await requestRecordingPermissionsAsync().catch(() => null);
    setMic(p?.granted ? 'on' : 'denied');
  };

  // Listening: mic hops → frames → pitch → steady reading. Stops in the background.
  useEffect(() => {
    const studio = MusicaStudio;
    if (mic !== 'on' || !studio?.startTuner) return;
    const frames = new FrameBuffer(2048);
    let state = tunerStart();
    let running = false;
    const sub = studio.addListener('onTunerFrame', (e) => {
      const f = frames.push(e.samples);
      if (!f) return;
      const { hz } = detectPitch(f, e.rate);
      state = tunerStep(state, hz, opts.current);
      if (state.justLocked) {
        haptic.success();
        const s = state.string;
        setTuned((t) => (t.has(s) ? t : new Set(t).add(s)));
      }
      setReading(state);
    });
    const start = async () => {
      if (running) return;
      running = true;
      try {
        if (!overGuitar) await pausePlayer();
        await studio.startTuner!();
      } catch (e) {
        running = false;
        setError(userMessage(e, 'The microphone isn’t available'));
        setMic('error');
      }
    };
    const stop = () => {
      if (!running) return;
      running = false;
      studio.stopTuner?.();
      frames.reset();
      state = tunerStart();
      setReading(state);
    };
    void start();
    const app = AppState.addEventListener('change', (s) => (s === 'active' ? void start() : stop()));
    return () => {
      app.remove();
      sub.remove();
      stop();
      // The mic switched the audio session to record: hand it back so AirPlay keeps working.
      if (!overGuitar) void restoreAudioMode();
    };
  }, [mic, overGuitar]);

  const pickTuning = () =>
    showActions({
      title: 'Tuning',
      actions: TUNINGS.map((t) => ({
        label: `${t.name} · ${tuningLabel(t)}`,
        icon: t.id === tuning.id ? ('checkmark' as const) : ('musical-note-outline' as const),
        onPress: () => {
          setTuningId(t.id);
          setManual(null);
          setTuned(new Set());
          save('tuner.tuning', t.id);
        },
      })),
    });

  const changeA4 = (d: number) => {
    const v = Math.max(A4_MIN, Math.min(A4_MAX, a4 + d));
    if (v === a4) return;
    haptic.tap();
    setA4(v);
    setTuned(new Set());
    save('tuner.a4', v);
  };

  const s = reading.string;
  const target = s >= 0 ? tuning.notes[s]! : null;
  const note = target !== null ? noteOf(target, tuning.flats) : null;
  const hearing = reading.hz > 0 && s >= 0;
  const cents = hearing ? reading.cents : 0;
  const shown = Math.max(-RANGE, Math.min(RANGE, cents));
  const color = reading.inTune ? GREEN : Math.abs(cents) <= 10 ? ACCENT : '#FF6B5B';
  const hint = !hearing
    ? manual !== null
      ? `Play the ${ordinal(6 - manual)} string`
      : 'Play a string'
    : reading.inTune
      ? 'In tune'
      : Math.abs(cents) > RANGE
        ? cents < 0
          ? 'Far too low · tune up'
          : 'Far too high · tune down'
        : `${Math.abs(Math.round(cents))} cents ${cents < 0 ? 'flat · tune up' : 'sharp · tune down'}`;

  return (
    <View style={styles.root}>
      <LinearGradient colors={['#1E2A22', '#0B0B0F']} style={StyleSheet.absoluteFill} />
      <View style={[styles.header, { paddingTop: insets.top + space.sm }]}>
        <IconButton name="chevron-down" label="Close" color="#fff" onPress={() => router.back()} />
        <View style={{ flex: 1, alignItems: 'center' }}>
          <Txt variant="headline" tone="white">
            Tuner
          </Txt>
          <Txt variant="subhead" tone="white" style={{ opacity: 0.7 }}>
            {tuning.name} · A4 = {a4} Hz
          </Txt>
        </View>
        <View style={{ width: 52 }} />
      </View>

      {mic === 'on' ? (
        <View style={styles.body}>
          <View style={styles.readout} accessibilityLiveRegion="polite" accessible accessibilityLabel={
            hearing && note ? `${note.name} string, ${hint}` : hint
          }>
            <Txt variant="caption" tone="white" style={styles.label}>
              {manual !== null ? 'STRING' : hearing ? 'AUTO · HEARING' : 'AUTO'}
            </Txt>
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', minHeight: 132 }}>
              {!note && manual === null ? (
                <Ionicons name="musical-note" size={88} color="#fff" style={{ opacity: 0.25, marginBottom: 20 }} />
              ) : (
                <Txt tone="white" style={[styles.note, { color: hearing ? color : '#fff', opacity: hearing ? 1 : 0.35 }]}>
                  {note?.name ?? noteOf(tuning.notes[manual!]!, tuning.flats).name}
                </Txt>
              )}
              {note && (
                <Txt variant="title" tone="white" style={{ opacity: 0.6, marginBottom: 18 }}>
                  {note.octave}
                </Txt>
              )}
            </View>
            <Txt variant="callout" tone="white" style={{ opacity: 0.7, fontVariant: ['tabular-nums'] }}>
              {hearing && target !== null
                ? `${reading.hz.toFixed(1)} Hz · target ${midiHz(target, a4).toFixed(1)} Hz`
                : ' '}
            </Txt>
          </View>

          <View style={styles.meter}>
            <View style={styles.scale}>
              {Array.from({ length: 11 }, (_, i) => (
                <View key={i} style={[styles.tick, i === 5 && styles.tickMid, { left: `${i * 10}%` }]} />
              ))}
              <View
                style={[
                  styles.zone,
                  {
                    left: `${50 - (IN_TUNE_CENTS / RANGE) * 50}%`,
                    width: `${(IN_TUNE_CENTS / RANGE) * 100}%`,
                    backgroundColor: reading.inTune ? GREEN : 'rgba(52,199,89,0.35)',
                  },
                ]}
              />
              {hearing && (
                <View style={[styles.needle, { left: `${50 + (shown / RANGE) * 50}%`, backgroundColor: color }]} />
              )}
            </View>
            <View style={styles.scaleLabels}>
              <Txt variant="caption" tone="white" style={styles.scaleText}>
                −50
              </Txt>
              <Txt variant="caption" tone="white" style={styles.scaleText}>
                0
              </Txt>
              <Txt variant="caption" tone="white" style={styles.scaleText}>
                +50
              </Txt>
            </View>
            <View style={styles.hintRow}>
              {reading.inTune && <Ionicons name="checkmark-circle" size={22} color={GREEN} />}
              <Txt variant="headline" tone="white" style={{ color: hearing ? color : '#fff' }}>
                {hint}
              </Txt>
            </View>
          </View>

          <View style={styles.strings} accessibilityRole="radiogroup">
            {tuning.notes.map((m, i) => {
              const on = s === i && hearing;
              const picked = manual === i;
              return (
                <Pressable
                  key={i}
                  onPress={() => {
                    haptic.tap();
                    setManual(picked ? null : i);
                  }}
                  style={[styles.string, picked && styles.stringPicked, on && { borderColor: color }]}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: picked }}
                  accessibilityLabel={`${ordinal(6 - i)} string, ${noteOf(m, tuning.flats).name}${tuned.has(i) ? ', tuned' : ''}`}
                >
                  <Txt variant="title" tone="white" style={{ fontWeight: '800' }}>
                    {noteOf(m, tuning.flats).name}
                  </Txt>
                  <Txt variant="caption" tone="white" style={{ opacity: 0.6 }}>
                    {6 - i}
                  </Txt>
                  {tuned.has(i) && <Ionicons name="checkmark" size={14} color={GREEN} style={styles.check} />}
                </Pressable>
              );
            })}
          </View>
          <Txt variant="caption" tone="white" style={{ textAlign: 'center', opacity: 0.6 }}>
            {manual === null ? 'Auto: musica works out the string. Tap one to tune just that string' : 'Tap it again for auto'}
          </Txt>

          <View style={[styles.tools, { paddingBottom: insets.bottom + space.md }]}>
            <Pressable style={styles.chip} onPress={pickTuning} accessibilityRole="button" accessibilityLabel={`Tuning: ${tuning.name}`}>
              <Ionicons name="options" size={16} color="#fff" />
              <Txt variant="callout" tone="white">
                {tuning.name}
              </Txt>
            </Pressable>
            <View style={styles.chip}>
              <IconButton name="remove" label="Lower the reference pitch" color="#fff" onPress={() => changeA4(-1)} />
              <Txt variant="callout" tone="white" style={{ fontVariant: ['tabular-nums'] }}>
                A4 {a4} Hz
              </Txt>
              <IconButton name="add" label="Raise the reference pitch" color="#fff" onPress={() => changeA4(1)} />
            </View>
          </View>
        </View>
      ) : (
        <View style={styles.center}>
          <Ionicons name={mic === 'error' ? 'alert-circle-outline' : 'mic-outline'} size={48} color="#fff" />
          <Txt variant="title" tone="white" style={{ textAlign: 'center' }}>
            {mic === 'error' ? 'The tuner can’t listen' : 'Tune your guitar'}
          </Txt>
          <Txt variant="callout" tone="white" style={{ textAlign: 'center', opacity: 0.75 }}>
            {mic === 'error'
              ? error
              : mic === 'denied'
                ? 'musica needs the microphone to hear your strings. Allow it for musica in Settings.'
                : 'musica listens to your strings through the microphone. Nothing is recorded or sent.'}
          </Txt>
          {mic === 'ask' && <Button title="Allow the microphone" icon="mic" onPress={() => void allow()} />}
          {mic === 'denied' && <Button title="Open Settings" icon="settings-outline" onPress={() => void Linking.openSettings()} />}
        </View>
      )}
      <SheetHost />
    </View>
  );
}

const ordinal = (n: number) => ['1st', '2nd', '3rd', '4th', '5th', '6th'][n - 1] ?? `${n}th`;

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0B0B0F' },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.md },
  body: { flex: 1, justifyContent: 'space-between', paddingHorizontal: space.lg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.md, padding: space.xl },
  readout: { alignItems: 'center', marginTop: space.xl },
  label: { letterSpacing: 1.2, opacity: 0.6, fontWeight: '700' },
  note: { fontSize: 120, lineHeight: 132, fontWeight: '800' },
  meter: { gap: space.sm },
  scale: { height: 56, justifyContent: 'center' },
  tick: { position: 'absolute', width: 2, height: 16, marginLeft: -1, backgroundColor: 'rgba(255,255,255,0.35)' },
  tickMid: { height: 32, backgroundColor: 'rgba(255,255,255,0.8)' },
  zone: { position: 'absolute', height: 40, borderRadius: 6 },
  needle: { position: 'absolute', width: 6, height: 56, marginLeft: -3, borderRadius: 3 },
  scaleLabels: { flexDirection: 'row', justifyContent: 'space-between' },
  scaleText: { opacity: 0.5, letterSpacing: 0 },
  hintRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm, minHeight: 32 },
  strings: { flexDirection: 'row', justifyContent: 'space-between', gap: space.sm },
  string: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: space.md,
    borderRadius: radius.md,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: 2,
    borderColor: 'transparent',
  },
  stringPicked: { backgroundColor: 'rgba(255,213,74,0.25)' },
  check: { position: 'absolute', top: 4, right: 6 },
  tools: { flexDirection: 'row', justifyContent: 'center', gap: space.md, flexWrap: 'wrap' },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.xs,
    paddingHorizontal: space.md,
    minHeight: 48,
    borderRadius: radius.full,
    backgroundColor: 'rgba(255,255,255,0.1)',
  },
});
