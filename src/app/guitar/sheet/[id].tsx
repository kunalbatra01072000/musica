import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useLocalSearchParams } from 'expo-router';
import { type ComponentRef, memo, type RefObject, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Share, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { openDb } from '@/db/client';
import type { GuitarChart } from '@/db/repos/guitar';
import { getTrack, type TrackRow } from '@/db/repos/library';
import { getSetting, setSetting } from '@/db/repos/settings';
import { makeChart, savedChart } from '@/guitar/analyze';
import { chartPattern } from '@/guitar/backing';
import { type ChordId, chordUsage, flatKey, NO_CHORD, shapeName, transpose } from '@/guitar/chords';
import { CHORD_MODEL, chordModelInstalled, downloadChordModel, guitarAvailable } from '@/guitar/model';
import {
  clampPitch,
  type Simplify,
  SIMPLIFY_LABEL,
  simplifyChords,
  SPEED_MIN,
  SPEED_STEP,
  type StrumBar,
  strumBars,
  sheetRows,
  type SheetRow,
} from '@/guitar/practice';
import { chordPro, chordsOverLine } from '@/guitar/sheet';
import { capoChoices, shapeWithCapo } from '@/guitar/shapes';
import { patternText } from '@/guitar/strum';
import { ChordDiagram } from '@/guitar/ui/ChordDiagram';
import { heavyJobBusy } from '@/lib/heavyJobs';
import { userMessage } from '@/lib/errors';
import { absUri } from '@/lib/paths';
import { toast } from '@/store/toast';
import { linesFor } from '@/studio/lines';
import type { KaraokeLine } from '@/studio/melody';
import { preparedAsset, setSinging } from '@/studio/prepare';
import { radius, space } from '@/theme/tokens';
import { Button, haptic, IconButton, Txt } from '@/ui/primitives';
import { SheetHost, showActions } from '@/ui/sheets';

type Phase = 'loading' | 'consent' | 'analyzing' | 'ready' | 'error';
const ACCENT = '#FFD54A';
const LEVELS: Simplify[] = ['beginner', 'normal', 'full'];

/**
 * Practice sheet: nothing plays. Each chord with its strumming written out bar by bar, under the
 * lyrics, for the pitch and capo you choose. A silent clock (a tap you feel on every beat) can
 * walk through it at the song's tempo or slower, or tap a bar to move on yourself.
 */
export default function PracticeSheet() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const trackId = Number(id);
  const insets = useSafeAreaInsets();
  const [track, setTrack] = useState<TrackRow | null>(null);
  const [audio, setAudio] = useState<string | null>(null);
  const [chart, setChart] = useState<GuitarChart | null>(null);
  const [lines, setLines] = useState<KaraokeLine[]>([]);
  const [phase, setPhase] = useState<Phase>('loading');
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(0);
  const [downloading, setDownloading] = useState<number | null>(null);
  const [pitch, setPitch] = useState(0);
  const [capo, setCapo] = useState<number | null>(null);
  const [level, setLevel] = useState<Simplify>('beginner');
  const [speed, setSpeed] = useState(1);
  const [feel, setFeel] = useState(true);
  // The silent clock: song time it's at, and whether it's running.
  const [pos, setPos] = useState(0);
  const [running, setRunning] = useState(false);
  const mounted = useRef(true);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const rowY = useRef<number[]>([]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const analyze = useCallback(async (t: TrackRow, src: string) => {
    if (heavyJobBusy()) throw new Error('musica is busy preparing a song or making a remix. Try again when it’s done');
    setPhase('analyzing');
    setProgress(0);
    setSinging(true);
    try {
      const c = await makeChart(t, src, (p) => mounted.current && setProgress(p));
      if (mounted.current) {
        setChart(c);
        setPhase('ready');
      }
    } finally {
      setSinging(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const db = await openDb();
        const t = await getTrack(db, trackId);
        if (!t) throw new Error('Song not found');
        const lv = await getSetting<Simplify>(db, 'guitar.simplify', 'beginner');
        const a = await preparedAsset(t.id);
        // Works before a song is prepared: the chords are worked out from the song itself then.
        const src = a ? absUri(a.instrumentalPath)! : absUri(t.filePath)!;
        const saved = await savedChart(t.id);
        if (!alive) return;
        setLevel(LEVELS.includes(lv) ? lv : 'beginner');
        setTrack(t);
        setAudio(src);
        if (saved) {
          setChart(saved);
          setPhase('ready');
          return;
        }
        if (!guitarAvailable()) throw new Error('Install the latest musica build to use Guitar mode');
        if (!chordModelInstalled()) {
          setPhase('consent');
          return;
        }
        await analyze(t, src);
      } catch (e) {
        if (!alive) return;
        setError(userMessage(e, 'Couldn’t get the chords'));
        setPhase('error');
      }
    })();
    return () => {
      alive = false;
    };
  }, [trackId, analyze]);

  // Lyrics, once the chart knows the song's length.
  useEffect(() => {
    if (!track || !chart) return;
    let alive = true;
    void preparedAsset(track.id).then((a) =>
      linesFor(track.id, { words: a?.words ?? null }, chart.duration).then((kl) => alive && setLines(kl)),
    );
    return () => {
      alive = false;
    };
  }, [track, chart]);

  const consent = async (download: boolean) => {
    if (!track || !audio) return;
    try {
      if (download) {
        setDownloading(0);
        await downloadChordModel((f) => mounted.current && setDownloading(f));
        setDownloading(null);
      }
      await analyze(track, audio);
    } catch (e) {
      setDownloading(null);
      setError(userMessage(e, 'Couldn’t get the chords'));
      setPhase('error');
    }
  };

  // ---------- The sheet ----------

  const simple = useMemo(
    () => (chart ? simplifyChords(chart.chords, chart.bars, chart.beats, level) : []),
    [chart, level],
  );
  const sounding = useMemo(() => simple.map((s) => ({ ...s, chord: transpose(s.chord, pitch) })), [simple, pitch]);
  const choices = useMemo(() => capoChoices(chordUsage(sounding)), [sounding]);
  const capoNow = capo ?? choices[0]?.capo ?? 0;
  const name = useCallback(
    (c: ChordId) => (c < 0 ? 'N.C.' : shapeName(shapeWithCapo(c, capoNow).chord)),
    [capoNow],
  );
  const pattern = chart ? chartPattern(chart) : null;
  const sBars = useMemo(
    () => (chart && pattern ? strumBars(sounding, chart.bars, chart.beats, pattern) : []),
    [chart, sounding, pattern],
  );
  const rows = useMemo(() => sheetRows(lines, sBars), [lines, sBars]);
  const barIdx = Math.max(0, sBars.findLastIndex((b) => b.start <= pos + 0.02));
  const bar = sBars[barIdx];
  const eighth = bar ? Math.max(0, bar.slots.findLastIndex((s) => s.t <= pos + 0.02)) : 0;
  const rowIdx = bar ? rows.findIndex((r) => r.bars.includes(bar)) : -1;

  // ---------- Silent clock ----------

  const clock = useRef({ t0: 0, from: 0, beat: -1 });
  const posRef = useRef(0);
  useEffect(() => {
    posRef.current = pos;
  }, [pos]);
  useEffect(() => {
    if (!running || !chart) return;
    clock.current = { t0: Date.now(), from: posRef.current, beat: -1 };
    const iv = setInterval(() => {
      const c = clock.current;
      const t = c.from + ((Date.now() - c.t0) / 1000) * speed;
      if (t >= chart.duration) {
        setRunning(false);
        return;
      }
      const beat = chart.beats.findLastIndex((b) => b <= t);
      if (beat !== c.beat) {
        c.beat = beat;
        if (feel) haptic.tap();
      }
      setPos(t);
    }, 40);
    return () => clearInterval(iv);
  }, [running, chart, speed, feel]);

  const goTo = useCallback(
    (i: number) => {
      const b = sBars[Math.max(0, Math.min(sBars.length - 1, i))];
      if (!b) return;
      haptic.tap();
      clock.current = { t0: Date.now(), from: b.start, beat: -1 };
      setPos(b.start);
    },
    [sBars],
  );
  const onBar = useCallback((b: StrumBar) => goTo(sBars.indexOf(b)), [goTo, sBars]);
  const onRowLayout = useCallback((i: number, y: number) => {
    rowY.current[i] = y;
  }, []);

  useEffect(() => {
    if (rowIdx < 0) return;
    const y = rowY.current[rowIdx];
    if (y !== undefined) scrollRef.current?.scrollTo({ y: Math.max(0, y - 24), animated: true });
  }, [rowIdx]);

  // ---------- Controls ----------

  const changePitch = (d: number) => {
    const p = clampPitch(pitch + d);
    if (p === pitch) return;
    haptic.tap();
    setPitch(p);
    setCapo(null);
  };
  const changeSpeed = (d: number) => {
    const s = Math.round(Math.max(SPEED_MIN, Math.min(1, speed + d * SPEED_STEP)) * 100) / 100;
    if (s === speed) return;
    haptic.tap();
    // The clock carries on from where it is, at the new tempo.
    clock.current = { t0: Date.now(), from: pos, beat: clock.current.beat };
    setSpeed(s);
  };
  const pickCapo = () =>
    showActions({
      title: 'Capo',
      subtitle: 'Put the capo on this fret and play these shapes. Easiest first.',
      actions: choices.slice(0, 6).map((c) => ({
        label: `${c.capo ? `Capo ${c.capo}` : 'No capo'}: ${c.shapes
          .slice(0, 5)
          .map((s) => shapeName(s.chord))
          .join(' ')}${c.barreShare > 0 ? ' · some barre' : ''}`,
        icon: 'git-commit-outline' as const,
        selected: c.capo === capoNow,
        onPress: () => setCapo(c.capo),
      })),
    });
  const pickLevel = () =>
    showActions({
      title: 'Chords',
      subtitle: 'Beginner changes chord only at the start of a bar, where the strumming starts.',
      actions: LEVELS.map((l) => ({
        label: SIMPLIFY_LABEL[l],
        icon: 'musical-notes-outline' as const,
        selected: l === level,
        onPress: () => {
          setLevel(l);
          void openDb().then((db) => setSetting(db, 'guitar.simplify', l));
        },
      })),
    });
  const share = async () => {
    if (!chart || !track || !pattern) return;
    const text = chordPro(simple, lines, chart.bars, chart.beats, {
      title: track.title,
      artist: track.artist,
      semitones: pitch,
      capo: capoNow,
      flats: flatKey((chart.key + pitch + 12) % 12, chart.minor),
      strum: patternText(pattern),
    });
    try {
      await Share.share({ message: text, title: `${track.title} (chords)` });
    } catch (e) {
      toast(userMessage(e, 'Couldn’t open sharing'), 'alert-circle');
    }
  };

  const nowChord = bar?.slots[eighth]?.chord ?? NO_CHORD;
  const tempo = chart ? Math.round(chart.bpm * speed) : 0;

  return (
    <View style={styles.root}>
      <LinearGradient colors={['#2A2418', '#0B0B0F']} style={StyleSheet.absoluteFill} />
      <View style={[styles.header, { paddingTop: insets.top + space.sm }]}>
        <IconButton name="chevron-down" label="Close" color="#fff" onPress={() => router.back()} />
        <View style={{ flex: 1, alignItems: 'center' }}>
          <Txt variant="headline" tone="white" numberOfLines={1}>
            {track?.title ?? ''}
          </Txt>
          <Txt variant="subhead" tone="white" numberOfLines={1} style={{ opacity: 0.7 }}>
            Practice sheet · nothing plays
          </Txt>
        </View>
        {chart ? (
          <IconButton name="share-outline" label="Share the chord sheet" color="#fff" onPress={() => void share()} />
        ) : (
          <View style={{ width: 52 }} />
        )}
      </View>

      {(phase === 'loading' || phase === 'analyzing') && (
        <View style={styles.center} accessibilityLiveRegion="polite">
          <MaterialCommunityIcons name="guitar-acoustic" size={48} color="#fff" />
          <Txt variant="title" tone="white" style={{ textAlign: 'center' }}>
            {phase === 'loading' ? 'Opening…' : 'Working out the chords…'}
          </Txt>
          {phase === 'analyzing' ? (
            <View style={styles.bar}>
              <View style={[styles.barFill, { width: `${Math.max(3, progress * 100)}%` }]} />
            </View>
          ) : (
            <ActivityIndicator color="#fff" />
          )}
        </View>
      )}

      {phase === 'consent' && (
        <View style={styles.center}>
          <MaterialCommunityIcons name="guitar-acoustic" size={48} color="#fff" />
          <Txt variant="title" tone="white" style={{ textAlign: 'center' }}>
            Get the chords
          </Txt>
          <Txt variant="subhead" tone="white" style={styles.note}>
            musica works out the chords on this phone with a chord model, a one-time download of{' '}
            {CHORD_MODEL.mb} MB. Nothing is uploaded.
          </Txt>
          {downloading !== null ? (
            <View style={styles.bar}>
              <View style={[styles.barFill, { width: `${Math.max(3, downloading * 100)}%` }]} />
            </View>
          ) : (
            <>
              <Button
                title={`Download · ${CHORD_MODEL.mb} MB`}
                icon="cloud-download-outline"
                onPress={() => void consent(true)}
                style={{ alignSelf: 'stretch' }}
              />
              <Button
                title="Use basic chords"
                kind="secondary"
                onDark
                onPress={() => void consent(false)}
                style={{ alignSelf: 'stretch' }}
              />
            </>
          )}
        </View>
      )}

      {phase === 'error' && (
        <View style={styles.center}>
          <Ionicons name="alert-circle" size={44} color="#fff" />
          <Txt variant="headline" tone="white" style={{ textAlign: 'center' }}>
            {error}
          </Txt>
          <Button title="Close" kind="secondary" onDark onPress={() => router.back()} />
        </View>
      )}

      {phase === 'ready' && chart && (
        <>
          <View style={styles.now}>
            {nowChord !== NO_CHORD ? (
              <ChordDiagram shape={shapeWithCapo(nowChord, capoNow)} width={84} />
            ) : (
              <View style={{ width: 84 }} />
            )}
            <View style={{ flex: 1, gap: space.xs }}>
              <View style={styles.strokes}>
                {(bar?.slots ?? []).map((s, k) => (
                  <View key={k} style={{ alignItems: 'center', gap: 2 }}>
                    <Txt variant="caption" style={[styles.slotChord, { opacity: s.label && s.chord !== NO_CHORD ? 1 : 0 }]}>
                      {s.label && s.chord !== NO_CHORD ? name(s.chord) : '·'}
                    </Txt>
                    <View style={[styles.slot, running && k === eighth && styles.slotOn]}>
                      <Txt variant="callout" tone="white" style={{ fontWeight: '800', opacity: s.stroke === '-' ? 0.35 : 1 }}>
                        {s.stroke === 'D' ? '↓' : s.stroke === 'U' ? '↑' : '·'}
                      </Txt>
                    </View>
                  </View>
                ))}
              </View>
              <Txt variant="caption" tone="white" style={{ opacity: 0.7, letterSpacing: 0 }}>
                Bar {barIdx + 1} of {sBars.length}
                {capoNow ? ` · capo ${capoNow}` : ''}
                {pitch ? ` · pitch ${pitch > 0 ? '+' : ''}${pitch}` : ''}
              </Txt>
            </View>
          </View>

          <Rows
            scrollRef={scrollRef}
            rows={rows}
            spans={sounding}
            name={name}
            current={bar}
            onBar={onBar}
            onRowLayout={onRowLayout}
          />

          <View style={[styles.controls, { paddingBottom: insets.bottom + space.md }]}>
            <View style={styles.transport}>
              <IconButton name="play-skip-back" label="Previous bar" color="#fff" onPress={() => goTo(barIdx - 1)} />
              <Pressable
                style={styles.play}
                onPress={() => {
                  haptic.tap();
                  setRunning((r) => !r);
                }}
                accessibilityRole="button"
                accessibilityLabel={running ? 'Stop the silent clock' : 'Start the silent clock'}
              >
                <Ionicons name={running ? 'pause' : 'play'} size={28} color="#000" />
              </Pressable>
              <IconButton name="play-skip-forward" label="Next bar" color="#fff" onPress={() => goTo(barIdx + 1)} />
            </View>
            <Txt variant="caption" tone="white" style={styles.hint}>
              {running
                ? `Silent clock at ${tempo} BPM${feel ? ', a tap you feel on every beat' : ''}. Nothing plays.`
                : 'Tap a bar to start there. Play runs a silent clock at the song’s tempo.'}
            </Txt>
            <View style={styles.tools}>
              <View style={styles.box}>
                <IconButton name="remove" label="Lower the song" color="#fff" onPress={() => changePitch(-1)} />
                <Txt variant="callout" tone="white" style={styles.boxLabel}>
                  {pitch ? `Pitch ${pitch > 0 ? '+' : ''}${pitch}` : 'Pitch'}
                </Txt>
                <IconButton name="add" label="Raise the song" color="#fff" onPress={() => changePitch(1)} />
              </View>
              <Chip label={capoNow ? `Capo ${capoNow}` : 'No capo'} onPress={pickCapo} />
              <View style={styles.box}>
                <IconButton name="remove" label="Slower" color="#fff" onPress={() => changeSpeed(-1)} />
                <Txt variant="callout" tone="white" style={styles.boxLabel}>
                  {speed < 1 ? `${Math.round(speed * 100)}%` : 'Speed'}
                </Txt>
                <IconButton name="add" label="Faster" color="#fff" onPress={() => changeSpeed(1)} />
              </View>
              <Chip label={`${SIMPLIFY_LABEL[level]} chords`} onPress={pickLevel} />
              <Chip label={feel ? 'Beat tap on' : 'Beat tap off'} on={feel} onPress={() => setFeel((f) => !f)} />
            </View>
          </View>
        </>
      )}
      <SheetHost />
    </View>
  );
}

const Rows = memo(function Rows({
  scrollRef,
  rows,
  spans,
  name,
  current,
  onBar,
  onRowLayout,
}: {
  scrollRef: RefObject<ComponentRef<typeof ScrollView> | null>;
  rows: SheetRow[];
  spans: { start: number; end: number; chord: ChordId }[];
  name: (c: ChordId) => string;
  current: StrumBar | undefined;
  onBar: (b: StrumBar) => void;
  onRowLayout: (i: number, y: number) => void;
}) {
  return (
    <ScrollView ref={scrollRef} style={{ flex: 1 }} contentContainerStyle={styles.sheet}>
      {rows.map((r, i) => (
        <View key={i} onLayout={(e) => onRowLayout(i, e.nativeEvent.layout.y)} style={styles.row}>
          {r.line && (
            <View style={styles.words}>
              {chordsOverLine(r.line, spans).map((w, k) => (
                <View key={k}>
                  <Txt variant="caption" style={[styles.wordChord, { opacity: w.chord === null ? 0 : 1 }]}>
                    {w.chord === null ? '·' : name(w.chord)}
                  </Txt>
                  <Txt variant="body" tone="white">
                    {w.text}
                  </Txt>
                </View>
              ))}
            </View>
          )}
          {r.bars.length > 0 && (
            <View style={styles.bars}>
              {r.bars.map((b, k) => (
                <BarCell key={k} bar={b} name={name} on={b === current} onPress={onBar} />
              ))}
            </View>
          )}
        </View>
      ))}
    </ScrollView>
  );
});

const BarCell = memo(function BarCell({
  bar,
  name,
  on,
  onPress,
}: {
  bar: StrumBar;
  name: (c: ChordId) => string;
  on: boolean;
  onPress: (b: StrumBar) => void;
}) {
  // Each chord in the bar, then its strokes: "G ↓ ↓ ↑ ↓ ↑".
  const parts: { chord: string | null; strokes: string }[] = [];
  for (const s of bar.slots) {
    if (s.label) parts.push({ chord: s.chord === NO_CHORD ? null : name(s.chord), strokes: '' });
    const last = parts[parts.length - 1]!;
    if (s.stroke !== '-') last.strokes += (last.strokes ? ' ' : '') + (s.stroke === 'D' ? '↓' : '↑');
  }
  const label = parts.map((p) => `${p.chord ?? 'rest'} ${p.strokes}`).join(', ');
  return (
    <Pressable
      style={[styles.cell, on && styles.cellOn]}
      onPress={() => onPress(bar)}
      accessibilityRole="button"
      accessibilityLabel={label.replace(/↓/g, 'down').replace(/↑/g, 'up')}
    >
      {parts.map((p, i) => (
        <Txt key={i} variant="callout" tone="white" style={{ letterSpacing: 0 }}>
          <Txt variant="callout" style={styles.cellChord}>
            {p.chord ?? '·'}
          </Txt>{' '}
          {p.strokes}
        </Txt>
      ))}
    </Pressable>
  );
});

function Chip({ label, on, onPress }: { label: string; on?: boolean; onPress: () => void }) {
  return (
    <Pressable
      style={[styles.chip, on && styles.chipOn]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={on === undefined ? undefined : { selected: on }}
    >
      <Txt variant="callout" tone="white">
        {label}
      </Txt>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0B0B0F' },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space.md },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.md, padding: space.xl },
  note: { textAlign: 'center', opacity: 0.8 },
  bar: { alignSelf: 'stretch', height: 6, borderRadius: 3, backgroundColor: 'rgba(255,255,255,0.15)' },
  barFill: { height: 6, borderRadius: 3, backgroundColor: ACCENT },
  now: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.sm },
  strokes: { flexDirection: 'row', gap: 4 },
  slot: {
    width: 30,
    height: 30,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255,255,255,0.1)',
  },
  slotOn: { backgroundColor: 'rgba(255,213,74,0.6)' },
  slotChord: { color: ACCENT, fontWeight: '800', letterSpacing: 0, minHeight: 16 },
  sheet: { paddingHorizontal: space.lg, paddingVertical: space.sm, gap: space.md },
  row: { gap: space.xs },
  words: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 6 },
  wordChord: { color: ACCENT, fontWeight: '800', letterSpacing: 0 },
  bars: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  cell: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: space.sm,
    paddingHorizontal: space.sm,
    paddingVertical: 6,
    borderRadius: radius.sm,
    backgroundColor: 'rgba(255,255,255,0.07)',
  },
  cellOn: { backgroundColor: 'rgba(255,213,74,0.35)' },
  cellChord: { color: ACCENT, fontWeight: '800' },
  controls: { paddingHorizontal: space.lg, gap: space.sm, paddingTop: space.sm },
  transport: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.xl },
  play: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: '#fff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  hint: { textAlign: 'center', opacity: 0.7, letterSpacing: 0 },
  tools: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: space.sm },
  box: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: radius.full,
    backgroundColor: 'rgba(255,255,255,0.1)',
  },
  boxLabel: { minWidth: 56, textAlign: 'center' },
  chip: {
    justifyContent: 'center',
    paddingHorizontal: space.md,
    minHeight: 48,
    borderRadius: radius.full,
    backgroundColor: 'rgba(255,255,255,0.1)',
  },
  chipOn: { backgroundColor: 'rgba(255,213,74,0.4)' },
});
